import type { CameraState, Vec3Tuple } from '../types';

export interface OrbitControllerCallbacks {
  onMove?: () => void;
  onTap?: (clientX: number, clientY: number) => void;
  onDoubleTap?: (clientX: number, clientY: number) => void;
  onLongPress?: (clientX: number, clientY: number) => void;
  onContextMenu?: (clientX: number, clientY: number) => void;
}

export interface OrbitControllerOptions {
  /** Elemento donde se capturan eventos de puntero (normalmente el `<canvas>`). */
  element: HTMLElement;
  /** Elemento que recibe eventos de teclado (nunca `window` en Obsidian `ItemView`). */
  keyboardScope?: HTMLElement;
  /** Margen izquierdo en px ignorado para gestos táctiles (reserva ~20px para el drawer de iOS). */
  iosLeftEdgeGuardPx?: number;
  initialRadius?: number;
  minDistance?: number;
  maxDistance?: number;
  callbacks?: OrbitControllerCallbacks;
  /** Se invoca cuando el usuario navega manualmente (puntero, rueda, teclado). */
  onUserInput?: () => void;
}

interface FlyAnimation {
  startMs: number;
  durationMs: number;
  fromTarget: Vec3Tuple;
  toTarget: Vec3Tuple;
  fromDist: number;
  toDist: number;
}

interface PointerTrack {
  x: number;
  y: number;
  button: number;
}

/**
 * Controlador de navegación 3D interna optimizado para iOS (`WKWebView`) y escritorio:
 * - Órbita suave con inercia, pan con 2 dedos / Shift+arrastre / clic derecho
 * - Pinch-zoom y rueda con **Dolly-Through** al atravesar `minDistance = 1.2`
 * - `flyTo()` con easing cúbico
 * - Teclado `WASD` + `Q`/`E` acotado al foco del contenedor (sin secuestrar `window`)
 * - Guardia de borde izquierdo en táctil (`iosLeftEdgeGuardPx`) para no romper el drawer de Obsidian iOS
 */
export class InternalOrbitController {
  private readonly element: HTMLElement;
  private readonly keyboardScope: HTMLElement;
  private readonly iosLeftEdgeGuardPx: number;
  private readonly minDistance: number;
  private readonly maxDistance: number;
  private readonly callbacks: OrbitControllerCallbacks;
  private readonly onUserInput: (() => void) | undefined;

  private theta = 0.62;
  private phi = 1.26;
  private radius: number;
  private targetTheta = 0.62;
  private targetPhi = 1.26;
  private targetRadius: number;

  private readonly target = new Float32Array([0, 0, 0]);
  private readonly desiredTarget = new Float32Array([0, 0, 0]);
  private readonly eye = new Float32Array([0, 0, 260]);
  private readonly forward = new Float32Array([0, 0, -1]);
  private readonly right = new Float32Array([1, 0, 0]);
  private readonly up = new Float32Array([0, 1, 0]);

  private readonly pointers = new Map<number, PointerTrack>();
  private readonly keysDown = new Set<string>();

  private movedDist = 0;
  private lastTapMs = 0;
  private lastTapX = 0;
  private lastTapY = 0;
  private longPressTimer: ReturnType<typeof setTimeout> | null = null;
  private longPressFired = false;
  private pinchDist = 0;
  private pinchMidX = 0;
  private pinchMidY = 0;
  private flyAnim: FlyAnimation | null = null;
  private movingUntilMs = 0;
  private disposed = false;

  constructor(options: OrbitControllerOptions) {
    this.element = options.element;
    this.keyboardScope = options.keyboardScope ?? options.element;
    this.iosLeftEdgeGuardPx = options.iosLeftEdgeGuardPx ?? 20;
    this.radius = options.initialRadius ?? 260;
    this.targetRadius = this.radius;
    this.minDistance = options.minDistance ?? 1.2;
    this.maxDistance = options.maxDistance ?? 2000;
    this.callbacks = options.callbacks ?? {};
    this.onUserInput = options.onUserInput;

    if (!this.keyboardScope.hasAttribute('tabindex')) {
      this.keyboardScope.setAttribute('tabindex', '0');
    }

    this.bindEvents();
  }

  public isMoving(nowMs: number): boolean {
    return nowMs < this.movingUntilMs || this.flyAnim !== null || this.pointers.size > 0;
  }

  public getRadius(): number {
    return this.radius;
  }

  public reset(radius = 260): void {
    this.frameTo(0, 0, 0, radius);
  }

  /**
   * Encuadre global: orienta la cámara a los ángulos por defecto y anima
   * el objetivo y la distancia hacia el encuadre indicado.
   */
  public frameTo(x: number, y: number, z: number, radius: number): void {
    this.flyAnim = null;
    this.targetTheta = 0.62;
    this.targetPhi = 1.26;
    this.targetRadius = Math.max(this.minDistance, radius);
    this.desiredTarget[0] = x;
    this.desiredTarget[1] = y;
    this.desiredTarget[2] = z;
    this.markMoving();
  }

  /** Coloca la cámara directamente (sin animación) en el encuadre indicado. */
  public snapTo(x: number, y: number, z: number, radius: number): void {
    this.frameTo(x, y, z, radius);
    this.theta = this.targetTheta;
    this.phi = this.targetPhi;
    this.radius = this.targetRadius;
    this.target[0] = x;
    this.target[1] = y;
    this.target[2] = z;
  }

  public flyTo(x: number, y: number, z: number, dist = 16, durationMs = 600): void {
    this.flyAnim = {
      startMs: performance.now(),
      durationMs,
      fromTarget: [this.target[0]!, this.target[1]!, this.target[2]!],
      toTarget: [x, y, z],
      fromDist: this.radius,
      toDist: Math.max(this.minDistance, dist),
    };
    this.markMoving();
  }

  /**
   * Zoom con Dolly-Through: al acercarse más allá de 8 u, empuja el pivote hacia adelante
   * para volar libremente por el interior del conectoma.
   */
  public applyZoom(scaleFactor: number): void {
    this.flyAnim = null;
    if (scaleFactor < 1 && this.targetRadius < 8) {
      const push = (1 - scaleFactor) * Math.max(2.2, this.targetRadius * 1.45);
      this.desiredTarget[0] = this.desiredTarget[0]! + this.forward[0]! * push;
      this.desiredTarget[1] = this.desiredTarget[1]! + this.forward[1]! * push;
      this.desiredTarget[2] = this.desiredTarget[2]! + this.forward[2]! * push;
      this.targetRadius = Math.max(
        this.minDistance,
        this.targetRadius * (0.6 + 0.4 * scaleFactor),
      );
    } else {
      this.targetRadius = Math.max(
        this.minDistance,
        Math.min(this.maxDistance, this.targetRadius * scaleFactor),
      );
    }
    this.markMoving();
  }

  public pan(dxPx: number, dyPx: number): void {
    this.flyAnim = null;
    const factor = Math.max(0.08, this.targetRadius * 0.0017);
    this.desiredTarget[0] =
      this.desiredTarget[0]! - (this.right[0]! * dxPx - this.up[0]! * dyPx) * factor;
    this.desiredTarget[1] =
      this.desiredTarget[1]! - (this.right[1]! * dxPx - this.up[1]! * dyPx) * factor;
    this.desiredTarget[2] =
      this.desiredTarget[2]! - (this.right[2]! * dxPx - this.up[2]! * dyPx) * factor;
    this.markMoving();
  }

  /**
   * Avanza la cámara y escribe directamente en `camera` (Zero-GC).
   */
  public update(dtSec: number, nowMs: number, outCamera: CameraState): void {
    if (this.flyAnim) {
      const progress = Math.min(1, (nowMs - this.flyAnim.startMs) / this.flyAnim.durationMs);
      const ease = 1 - Math.pow(1 - progress, 3);
      for (let i = 0; i < 3; i++) {
        const val =
          this.flyAnim.fromTarget[i]! +
          (this.flyAnim.toTarget[i]! - this.flyAnim.fromTarget[i]!) * ease;
        this.target[i] = val;
        this.desiredTarget[i] = val;
      }
      const r =
        this.flyAnim.fromDist + (this.flyAnim.toDist - this.flyAnim.fromDist) * ease;
      this.radius = r;
      this.targetRadius = r;
      if (progress >= 1) this.flyAnim = null;
    } else {
      if (this.keysDown.size > 0) {
        const sp = Math.max(12, this.radius * 0.55) * dtSec;
        if (this.keysDown.has('KeyW') || this.keysDown.has('ArrowUp')) {
          this.desiredTarget[0] = this.desiredTarget[0]! + this.forward[0]! * sp;
          this.desiredTarget[1] = this.desiredTarget[1]! + this.forward[1]! * sp;
          this.desiredTarget[2] = this.desiredTarget[2]! + this.forward[2]! * sp;
          this.markMoving();
        }
        if (this.keysDown.has('KeyS') || this.keysDown.has('ArrowDown')) {
          this.desiredTarget[0] = this.desiredTarget[0]! - this.forward[0]! * sp;
          this.desiredTarget[1] = this.desiredTarget[1]! - this.forward[1]! * sp;
          this.desiredTarget[2] = this.desiredTarget[2]! - this.forward[2]! * sp;
          this.markMoving();
        }
        if (this.keysDown.has('KeyD') || this.keysDown.has('ArrowRight')) {
          this.desiredTarget[0] = this.desiredTarget[0]! + this.right[0]! * sp;
          this.desiredTarget[2] = this.desiredTarget[2]! + this.right[2]! * sp;
          this.markMoving();
        }
        if (this.keysDown.has('KeyA') || this.keysDown.has('ArrowLeft')) {
          this.desiredTarget[0] = this.desiredTarget[0]! - this.right[0]! * sp;
          this.desiredTarget[2] = this.desiredTarget[2]! - this.right[2]! * sp;
          this.markMoving();
        }
        if (this.keysDown.has('KeyE')) {
          this.desiredTarget[1] = this.desiredTarget[1]! + sp;
          this.markMoving();
        }
        if (this.keysDown.has('KeyQ')) {
          this.desiredTarget[1] = this.desiredTarget[1]! - sp;
          this.markMoving();
        }
      }

      const k = 1 - Math.exp(-dtSec * 9.5);
      this.theta += (this.targetTheta - this.theta) * k;
      this.phi += (this.targetPhi - this.phi) * k;
      this.radius += (this.targetRadius - this.radius) * k;
      this.target[0] = this.target[0]! + (this.desiredTarget[0]! - this.target[0]!) * k;
      this.target[1] = this.target[1]! + (this.desiredTarget[1]! - this.target[1]!) * k;
      this.target[2] = this.target[2]! + (this.desiredTarget[2]! - this.target[2]!) * k;
    }

    const sp = Math.sin(this.phi);
    this.eye[0] = this.target[0]! + this.radius * sp * Math.sin(this.theta);
    this.eye[1] = this.target[1]! + this.radius * Math.cos(this.phi);
    this.eye[2] = this.target[2]! + this.radius * sp * Math.cos(this.theta);

    const fx = this.target[0]! - this.eye[0]!;
    const fy = this.target[1]! - this.eye[1]!;
    const fz = this.target[2]! - this.eye[2]!;
    const fl = Math.hypot(fx, fy, fz) || 1;
    this.forward[0] = fx / fl;
    this.forward[1] = fy / fl;
    this.forward[2] = fz / fl;

    let rx = -this.forward[2]!;
    let rz = this.forward[0]!;
    const rl = Math.hypot(rx, rz) || 1;
    rx /= rl;
    rz /= rl;
    this.right[0] = rx;
    this.right[1] = 0;
    this.right[2] = rz;

    this.up[0] = -rz * this.forward[1]!;
    this.up[1] = rz * this.forward[0]! - rx * this.forward[2]!;
    this.up[2] = rx * this.forward[1]!;

    outCamera.position[0] = this.eye[0]!;
    outCamera.position[1] = this.eye[1]!;
    outCamera.position[2] = this.eye[2]!;
    outCamera.target[0] = this.target[0]!;
    outCamera.target[1] = this.target[1]!;
    outCamera.target[2] = this.target[2]!;
    outCamera.up[0] = 0;
    outCamera.up[1] = 1;
    outCamera.up[2] = 0;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearLongPress();
    this.element.removeEventListener('pointerdown', this.onPointerDown);
    this.element.removeEventListener('pointermove', this.onPointerMove);
    this.element.removeEventListener('pointerup', this.onPointerUp);
    this.element.removeEventListener('pointercancel', this.onPointerCancel);
    this.element.removeEventListener('wheel', this.onWheel);
    this.element.removeEventListener('contextmenu', this.onContextMenu);
    this.keyboardScope.removeEventListener('keydown', this.onKeyDown);
    this.keyboardScope.removeEventListener('keyup', this.onKeyUp);
    this.keyboardScope.removeEventListener('blur', this.onBlur);
    this.pointers.clear();
    this.keysDown.clear();
  }

  private markMoving(): void {
    this.movingUntilMs = performance.now() + 240;
    this.callbacks.onMove?.();
  }

  private clearLongPress(): void {
    if (this.longPressTimer !== null) {
      clearTimeout(this.longPressTimer);
      this.longPressTimer = null;
    }
  }

  private readonly onPointerDown = (e: PointerEvent): void => {
    this.onUserInput?.();
    // No interferir con el gesto de borde izquierdo nativo del drawer de Obsidian en iOS
    if (e.pointerType === 'touch' && e.clientX <= this.iosLeftEdgeGuardPx) {
      return;
    }

    this.flyAnim = null;
    try {
      this.element.setPointerCapture(e.pointerId);
    } catch {
      // Algunos WebViews pueden rechazar setPointerCapture en gestos sintéticos
    }
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, button: e.button });
    this.movedDist = 0;
    this.longPressFired = false;
    this.clearLongPress();

    if (this.pointers.size === 1 && e.button === 0) {
      const sx = e.clientX;
      const sy = e.clientY;
      this.longPressTimer = setTimeout(() => {
        if (this.movedDist < 9 && this.pointers.size === 1) {
          this.longPressFired = true;
          this.callbacks.onLongPress?.(sx, sy);
        }
      }, 460);
    } else if (this.pointers.size === 2) {
      const pts = Array.from(this.pointers.values());
      const a = pts[0]!;
      const b = pts[1]!;
      this.pinchDist = Math.hypot(b.x - a.x, b.y - a.y);
      this.pinchMidX = (a.x + b.x) * 0.5;
      this.pinchMidY = (a.y + b.y) * 0.5;
    }
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;

    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    this.movedDist += Math.hypot(dx, dy);
    if (this.movedDist > 8) this.clearLongPress();

    p.x = e.clientX;
    p.y = e.clientY;

    if (this.pointers.size === 1) {
      if (e.shiftKey || p.button === 2 || e.buttons === 2) {
        this.pan(dx, dy);
      } else {
        this.targetTheta -= dx * 0.006;
        this.targetPhi = Math.max(0.06, Math.min(Math.PI - 0.06, this.targetPhi - dy * 0.0055));
        this.markMoving();
      }
    } else if (this.pointers.size === 2) {
      const pts = Array.from(this.pointers.values());
      const a = pts[0]!;
      const b = pts[1]!;
      const d = Math.hypot(b.x - a.x, b.y - a.y);
      const midX = (a.x + b.x) * 0.5;
      const midY = (a.y + b.y) * 0.5;
      if (this.pinchDist > 1) {
        this.applyZoom(this.pinchDist / Math.max(10, d));
      }
      this.pan(midX - this.pinchMidX, midY - this.pinchMidY);
      this.pinchDist = d;
      this.pinchMidX = midX;
      this.pinchMidY = midY;
    }
  };

  private readonly onPointerUp = (e: PointerEvent): void => {
    this.clearLongPress();
    const info = this.pointers.get(e.pointerId);
    if (!info) return;
    const wasSingle = this.pointers.size === 1;
    this.pointers.delete(e.pointerId);

    if (wasSingle && info.button === 0 && this.movedDist < 9 && !this.longPressFired) {
      const now = performance.now();
      if (
        now - this.lastTapMs < 320 &&
        Math.hypot(e.clientX - this.lastTapX, e.clientY - this.lastTapY) < 24
      ) {
        this.callbacks.onDoubleTap?.(e.clientX, e.clientY);
        this.lastTapMs = 0;
      } else {
        this.callbacks.onTap?.(e.clientX, e.clientY);
        this.lastTapMs = now;
        this.lastTapX = e.clientX;
        this.lastTapY = e.clientY;
      }
    }
  };

  private readonly onPointerCancel = (e: PointerEvent): void => {
    this.clearLongPress();
    this.pointers.delete(e.pointerId);
  };

  private readonly onWheel = (e: WheelEvent): void => {
    this.onUserInput?.();
    e.preventDefault();
    this.applyZoom(Math.exp(e.deltaY * 0.00125));
  };

  private readonly onContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
    if (this.movedDist < 9) {
      this.callbacks.onContextMenu?.(e.clientX, e.clientY);
    }
  };

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    this.onUserInput?.();
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
      return;
    }
    this.keysDown.add(e.code);
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    this.keysDown.delete(e.code);
  };

  private readonly onBlur = (): void => {
    this.keysDown.clear();
  };

  private bindEvents(): void {
    this.element.addEventListener('pointerdown', this.onPointerDown);
    this.element.addEventListener('pointermove', this.onPointerMove);
    this.element.addEventListener('pointerup', this.onPointerUp);
    this.element.addEventListener('pointercancel', this.onPointerCancel);
    this.element.addEventListener('wheel', this.onWheel, { passive: false });
    this.element.addEventListener('contextmenu', this.onContextMenu);
    this.keyboardScope.addEventListener('keydown', this.onKeyDown);
    this.keyboardScope.addEventListener('keyup', this.onKeyUp);
    this.keyboardScope.addEventListener('blur', this.onBlur);
  }
}
