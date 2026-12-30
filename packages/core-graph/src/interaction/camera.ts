import type { CameraState, Vec3Tuple } from '../types';

export interface OrbitControllerCallbacks {
  onMove?: () => void;
  onTap?: (clientX: number, clientY: number, pointerType?: string) => void;
  onDoubleTap?: (clientX: number, clientY: number, pointerType?: string) => void;
  onLongPress?: (clientX: number, clientY: number) => void;
  onContextMenu?: (clientX: number, clientY: number) => void;
  onHover?: (clientX: number, clientY: number) => void;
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
  fovDeg?: number;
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
  pointerType: string;
}

/** Radio de layout de referencia con el que se calibraron dolly, fly-to y LOD. */
export const REFERENCE_LAYOUT_RADIUS = 260;
export const DOLLY_THROUGH_RADIUS = 8;
export const DEFAULT_FLY_TO_DIST = 16;
export const DEFAULT_CAMERA_FOV_DEG = 52;

/**
 * Normaliza `wheel.deltaMode`: 0 = píxeles, 1 = líneas (×16), 2 = páginas (× alto del viewport).
 */
export function normalizeWheelDelta(deltaY: number, deltaMode: number, viewportCssHeight: number): number {
  if (deltaMode === 1) return deltaY * 16;
  if (deltaMode === 2) return deltaY * Math.max(1, viewportCssHeight);
  return deltaY;
}

/** Factor de paneo en unidades de mundo por píxel CSS: `2 * R * tan(fov/2) / height`. */
export function panWorldPerPixel(targetRadius: number, fovDeg: number, viewportCssHeight: number): number {
  const h = Math.max(1, viewportCssHeight);
  const fov = Number.isFinite(fovDeg) && fovDeg > 1 ? fovDeg : DEFAULT_CAMERA_FOV_DEG;
  return (2 * targetRadius * Math.tan((fov * Math.PI) / 360)) / h;
}

export function layoutScaleFromRadius(layoutRadius: number): number {
  return Math.max(0.25, layoutRadius / REFERENCE_LAYOUT_RADIUS);
}

/**
 * Punto de mundo bajo `(localX, localY)` en el plano que pasa por `desiredTarget`
 * y es perpendicular al rayo de vista. Devuelve `false` si el rayo es paralelo al plano.
 */
export function worldPointOnTargetPlane(
  eyeX: number,
  eyeY: number,
  eyeZ: number,
  targetX: number,
  targetY: number,
  targetZ: number,
  forwardX: number,
  forwardY: number,
  forwardZ: number,
  rightX: number,
  rightY: number,
  rightZ: number,
  upX: number,
  upY: number,
  upZ: number,
  fovDeg: number,
  viewWidth: number,
  viewHeight: number,
  localX: number,
  localY: number,
  out: Float32Array,
): boolean {
  const w = Math.max(1, viewWidth);
  const h = Math.max(1, viewHeight);
  const ndcX = (localX / w) * 2 - 1;
  const ndcY = 1 - (localY / h) * 2;
  const tanV = Math.tan(((Number.isFinite(fovDeg) && fovDeg > 1 ? fovDeg : DEFAULT_CAMERA_FOV_DEG) * Math.PI) / 360);
  const tanH = tanV * (w / h);
  let dx = forwardX + rightX * ndcX * tanH + upX * ndcY * tanV;
  let dy = forwardY + rightY * ndcX * tanH + upY * ndcY * tanV;
  let dz = forwardZ + rightZ * ndcX * tanH + upZ * ndcY * tanV;
  const dl = Math.hypot(dx, dy, dz) || 1;
  dx /= dl;
  dy /= dl;
  dz /= dl;
  const denom = dx * forwardX + dy * forwardY + dz * forwardZ;
  if (Math.abs(denom) < 1e-8) return false;
  const t =
    ((targetX - eyeX) * forwardX + (targetY - eyeY) * forwardY + (targetZ - eyeZ) * forwardZ) / denom;
  out[0] = eyeX + dx * t;
  out[1] = eyeY + dy * t;
  out[2] = eyeZ + dz * t;
  return Number.isFinite(out[0]!) && Number.isFinite(out[1]!) && Number.isFinite(out[2]!);
}

/**
 * Controlador de navegación 3D interna optimizado para iOS (`WKWebView`) y escritorio:
 * - Órbita suave con inercia, pan con 2 dedos / Shift+arrastre / clic derecho
 * - Pinch-zoom y rueda anclados al cursor / punto medio, con **Dolly-Through**
 * - `flyTo()` con easing cúbico
 * - Teclado `WASD` + `Q`/`E` acotado al foco del contenedor (sin secuestrar `window`)
 * - Guardia de borde izquierdo en táctil (`iosLeftEdgeGuardPx`) solo si el host la activa
 */
export class InternalOrbitController {
  private readonly element: HTMLElement;
  private readonly keyboardScope: HTMLElement;
  private readonly iosLeftEdgeGuardPx: number;
  private minDistance: number;
  private maxDistance: number;
  private readonly callbacks: OrbitControllerCallbacks;
  private readonly onUserInput: (() => void) | undefined;

  private theta = 0.62;
  private phi = 1.26;
  private radius: number;
  private targetTheta = 0.62;
  private targetPhi = 1.26;
  private targetRadius: number;
  private fovDeg: number;
  private layoutRadius = REFERENCE_LAYOUT_RADIUS;
  private viewportCssWidth = 1;
  private viewportCssHeight = 1;

  private readonly target = new Float32Array([0, 0, 0]);
  private readonly desiredTarget = new Float32Array([0, 0, 0]);
  private readonly eye = new Float32Array([0, 0, 260]);
  private readonly forward = new Float32Array([0, 0, -1]);
  private readonly right = new Float32Array([1, 0, 0]);
  private readonly up = new Float32Array([0, 1, 0]);
  private readonly anchorScratch = new Float32Array(3);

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
  private pinchGestureActive = false;
  private flyAnim: FlyAnimation | null = null;
  private movingUntilMs = 0;
  private disposed = false;
  private dragging = false;

  constructor(options: OrbitControllerOptions) {
    this.element = options.element;
    this.keyboardScope = options.keyboardScope ?? options.element;
    this.iosLeftEdgeGuardPx = options.iosLeftEdgeGuardPx ?? 0;
    this.radius = options.initialRadius ?? 260;
    this.targetRadius = this.radius;
    this.minDistance = options.minDistance ?? 1.2;
    this.maxDistance = options.maxDistance ?? 2000;
    this.fovDeg = options.fovDeg ?? DEFAULT_CAMERA_FOV_DEG;
    this.callbacks = options.callbacks ?? {};
    this.onUserInput = options.onUserInput;

    if (!this.keyboardScope.hasAttribute('tabindex')) {
      this.keyboardScope.setAttribute('tabindex', '0');
    }

    this.element.style.cursor = 'grab';
    this.bindEvents();
    this.syncViewportFromElement();
  }

  public isMoving(nowMs: number): boolean {
    return nowMs < this.movingUntilMs || this.flyAnim !== null || this.pointers.size > 0;
  }

  public getRadius(): number {
    return this.radius;
  }

  public getLayoutRadius(): number {
    return this.layoutRadius;
  }

  public setHoverCursor(hoveringSelectable: boolean): void {
    if (this.dragging || this.pointers.size > 0) {
      this.setCursor('grabbing');
      return;
    }
    this.setCursor(hoveringSelectable ? 'pointer' : 'grab');
  }

  public setViewport(widthCss: number, heightCss: number): void {
    this.viewportCssWidth = Math.max(1, widthCss);
    this.viewportCssHeight = Math.max(1, heightCss);
  }

  public setFovDeg(fovDeg: number): void {
    if (Number.isFinite(fovDeg) && fovDeg > 1) this.fovDeg = fovDeg;
  }

  public setLayoutRadius(radius: number): void {
    if (!Number.isFinite(radius) || radius <= 0) return;
    this.layoutRadius = radius;
    const scale = layoutScaleFromRadius(radius);
    this.maxDistance = Math.max(2000, radius * 8);
    this.minDistance = Math.max(0.4, 1.2 * Math.min(1, scale));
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

  public flyTo(x: number, y: number, z: number, dist = DEFAULT_FLY_TO_DIST, durationMs = 600): void {
    const scaled =
      dist === DEFAULT_FLY_TO_DIST ? dist * layoutScaleFromRadius(this.layoutRadius) : dist;
    this.flyAnim = {
      startMs: performance.now(),
      durationMs,
      fromTarget: [this.target[0]!, this.target[1]!, this.target[2]!],
      toTarget: [x, y, z],
      fromDist: this.radius,
      toDist: Math.max(this.minDistance, scaled),
    };
    this.markMoving();
  }

  /**
   * Zoom con Dolly-Through: al acercarse más allá del umbral escalado, empuja el pivote
   * hacia adelante. Si hay ancla de puntero, desplaza `desiredTarget` para que el punto
   * de mundo bajo el cursor permanezca fijo.
   */
  public applyZoom(scaleFactor: number, anchorClientX?: number, anchorClientY?: number): void {
    this.flyAnim = null;
    this.refreshBasisFromDesired();
    const prevRadius = this.targetRadius;
    const dollyGate = DOLLY_THROUGH_RADIUS * layoutScaleFromRadius(this.layoutRadius);
    if (scaleFactor < 1 && this.targetRadius < dollyGate) {
      const push = (1 - scaleFactor) * Math.max(2.2 * layoutScaleFromRadius(this.layoutRadius), this.targetRadius * 1.45);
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
    const actualScale = this.targetRadius / Math.max(1e-6, prevRadius);
    if (anchorClientX !== undefined && anchorClientY !== undefined) {
      this.anchorZoomToClient(anchorClientX, anchorClientY, actualScale);
    }
    this.markMoving();
  }

  public pan(dxPx: number, dyPx: number): void {
    this.flyAnim = null;
    this.refreshBasisFromDesired();
    const factor = panWorldPerPixel(this.targetRadius, this.fovDeg, this.viewportCssHeight);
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

    this.writeEyeAndBasis();
    if (Number.isFinite(outCamera.fovDeg) && outCamera.fovDeg > 1) {
      this.fovDeg = outCamera.fovDeg;
    }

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
    this.element.removeEventListener('pointerleave', this.onPointerLeave);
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

  private syncViewportFromElement(): void {
    const rect = this.element.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      this.viewportCssWidth = rect.width;
      this.viewportCssHeight = rect.height;
    }
  }

  private writeEyeAndBasis(): void {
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
  }

  /** Recalcula ojo y base usando el pivote deseado y el radio objetivo (estado post-input). */
  private refreshBasisFromDesired(): void {
    const sp = Math.sin(this.targetPhi);
    const eyeX = this.desiredTarget[0]! + this.targetRadius * sp * Math.sin(this.targetTheta);
    const eyeY = this.desiredTarget[1]! + this.targetRadius * Math.cos(this.targetPhi);
    const eyeZ = this.desiredTarget[2]! + this.targetRadius * sp * Math.cos(this.targetTheta);
    this.eye[0] = eyeX;
    this.eye[1] = eyeY;
    this.eye[2] = eyeZ;

    const fx = this.desiredTarget[0]! - eyeX;
    const fy = this.desiredTarget[1]! - eyeY;
    const fz = this.desiredTarget[2]! - eyeZ;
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
  }

  private anchorZoomToClient(clientX: number, clientY: number, actualScaleFactor: number): void {
    this.syncViewportFromElement();
    const rect = this.element.getBoundingClientRect();
    const localX = clientX - rect.left;
    const localY = clientY - rect.top;
    const ok = worldPointOnTargetPlane(
      this.eye[0]!,
      this.eye[1]!,
      this.eye[2]!,
      this.desiredTarget[0]!,
      this.desiredTarget[1]!,
      this.desiredTarget[2]!,
      this.forward[0]!,
      this.forward[1]!,
      this.forward[2]!,
      this.right[0]!,
      this.right[1]!,
      this.right[2]!,
      this.up[0]!,
      this.up[1]!,
      this.up[2]!,
      this.fovDeg,
      this.viewportCssWidth,
      this.viewportCssHeight,
      localX,
      localY,
      this.anchorScratch,
    );
    if (!ok) return;
    const k = 1 - actualScaleFactor;
    this.desiredTarget[0] = this.desiredTarget[0]! + (this.anchorScratch[0]! - this.desiredTarget[0]!) * k;
    this.desiredTarget[1] = this.desiredTarget[1]! + (this.anchorScratch[1]! - this.desiredTarget[1]!) * k;
    this.desiredTarget[2] = this.desiredTarget[2]! + (this.anchorScratch[2]! - this.desiredTarget[2]!) * k;
  }

  private reinitPinchBaseline(): void {
    if (this.pointers.size !== 2) {
      this.pinchDist = 0;
      return;
    }
    const pts = Array.from(this.pointers.values());
    const a = pts[0]!;
    const b = pts[1]!;
    this.pinchDist = Math.hypot(b.x - a.x, b.y - a.y);
    this.pinchMidX = (a.x + b.x) * 0.5;
    this.pinchMidY = (a.y + b.y) * 0.5;
  }

  private setCursor(kind: 'grab' | 'grabbing' | 'pointer'): void {
    if (this.element.style.cursor !== kind) this.element.style.cursor = kind;
  }

  private readonly onPointerDown = (e: PointerEvent): void => {
    this.onUserInput?.();
    // Guardia de borde izquierdo solo si el host (Obsidian iOS) la activa.
    if (
      this.iosLeftEdgeGuardPx > 0 &&
      e.pointerType === 'touch' &&
      e.clientX <= this.iosLeftEdgeGuardPx
    ) {
      return;
    }

    this.flyAnim = null;
    try {
      this.element.setPointerCapture(e.pointerId);
    } catch {
      // Algunos WebViews pueden rechazar setPointerCapture en gestos sintéticos
    }
    this.pointers.set(e.pointerId, {
      x: e.clientX,
      y: e.clientY,
      button: e.button,
      pointerType: e.pointerType,
    });
    this.movedDist = 0;
    this.longPressFired = false;
    this.clearLongPress();
    this.dragging = true;
    this.setCursor('grabbing');

    if (this.pointers.size === 1 && e.button === 0 && e.pointerType === 'touch') {
      const sx = e.clientX;
      const sy = e.clientY;
      this.longPressTimer = setTimeout(() => {
        if (this.movedDist < 9 && this.pointers.size === 1) {
          this.longPressFired = true;
          this.callbacks.onLongPress?.(sx, sy);
        }
      }, 460);
    } else if (this.pointers.size >= 2) {
      this.pinchGestureActive = true;
      this.reinitPinchBaseline();
    }
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    const p = this.pointers.get(e.pointerId);
    if (!p) {
      if (this.pointers.size === 0 && e.pointerType !== 'touch') {
        this.callbacks.onHover?.(e.clientX, e.clientY);
      }
      return;
    }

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
      this.pinchGestureActive = true;
      const pts = Array.from(this.pointers.values());
      const a = pts[0]!;
      const b = pts[1]!;
      const d = Math.hypot(b.x - a.x, b.y - a.y);
      const midX = (a.x + b.x) * 0.5;
      const midY = (a.y + b.y) * 0.5;
      if (this.pinchDist > 1) {
        this.applyZoom(this.pinchDist / Math.max(10, d), midX, midY);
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

    if (this.pointers.size === 0) {
      this.dragging = false;
      this.setCursor('grab');
    } else if (this.pointers.size === 2) {
      this.reinitPinchBaseline();
    }

    const suppressTap = this.pinchGestureActive;
    if (this.pointers.size === 0) this.pinchGestureActive = false;

    if (
      !suppressTap &&
      wasSingle &&
      info.button === 0 &&
      this.movedDist < 9 &&
      !this.longPressFired
    ) {
      const now = performance.now();
      if (
        now - this.lastTapMs < 320 &&
        Math.hypot(e.clientX - this.lastTapX, e.clientY - this.lastTapY) < 24
      ) {
        this.callbacks.onDoubleTap?.(e.clientX, e.clientY, info.pointerType);
        this.lastTapMs = 0;
      } else {
        this.callbacks.onTap?.(e.clientX, e.clientY, info.pointerType);
        this.lastTapMs = now;
        this.lastTapX = e.clientX;
        this.lastTapY = e.clientY;
      }
    }
  };

  private readonly onPointerCancel = (e: PointerEvent): void => {
    this.clearLongPress();
    this.pointers.delete(e.pointerId);
    if (this.pointers.size === 2) {
      this.pinchGestureActive = true;
      this.reinitPinchBaseline();
    } else if (this.pointers.size < 2) {
      this.pinchDist = 0;
    }
    if (this.pointers.size === 0) {
      this.pinchGestureActive = false;
      this.dragging = false;
      this.setCursor('grab');
    }
  };

  private readonly onPointerLeave = (): void => {
    if (!this.dragging && this.pointers.size === 0) {
      this.setCursor('grab');
    }
  };

  private readonly onWheel = (e: WheelEvent): void => {
    this.onUserInput?.();
    e.preventDefault();
    this.syncViewportFromElement();
    const dy = normalizeWheelDelta(e.deltaY, e.deltaMode, this.viewportCssHeight);
    this.applyZoom(Math.exp(dy * 0.00125), e.clientX, e.clientY);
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
    this.element.addEventListener('pointerleave', this.onPointerLeave);
    this.element.addEventListener('wheel', this.onWheel, { passive: false });
    this.element.addEventListener('contextmenu', this.onContextMenu);
    this.keyboardScope.addEventListener('keydown', this.onKeyDown);
    this.keyboardScope.addEventListener('keyup', this.onKeyUp);
    this.keyboardScope.addEventListener('blur', this.onBlur);
  }
}
