/**
 * Encuadre automático de cámara con márgenes seguros para el HUD (Fase 3A).
 *
 * Calcula el centro y la distancia de órbita para que la esfera envolvente de
 * todos los nodos visibles (incluidos los campos satélite periféricos) quede
 * dentro del área visible no tapada por la barra superior (HUD + migas de pan)
 * ni por la barra inferior de métricas.
 */

export interface SafeFrameMargins {
  /** Fracción de la altura reservada arriba (HUD superior + migas). */
  top: number;
  /** Fracción de la altura reservada abajo (barra de métricas). */
  bottom: number;
  /** Fracción del ancho reservada a cada lado. */
  side: number;
}

export const DEFAULT_SAFE_FRAME_MARGINS: SafeFrameMargins = {
  top: 0.14,
  bottom: 0.1,
  side: 0.04,
};

export interface SafeFrameInput {
  /** Posiciones xyz intercaladas. */
  positions: ArrayLike<number>;
  nodeCount: number;
  /** Nodos a ignorar (p. ej. nodos futuros); opcional. */
  skip?: (index: number) => boolean;
  /** Relación ancho/alto del viewport. */
  aspect: number;
  /** Campo de visión vertical en grados. */
  fovDeg: number;
  /** Ángulos de órbita (mismos convenios que InternalOrbitController). */
  theta?: number;
  phi?: number;
  margins?: Partial<SafeFrameMargins>;
  /** Radio extra por nodo (tamaño de esfera + etiqueta), en unidades de mundo. */
  padding?: number;
}

export interface SafeFrameResult {
  target: [number, number, number];
  distance: number;
  /** Centro geométrico de la caja envolvente. */
  boundsCenter: [number, number, number];
  radius: number;
  includedNodes: number;
}

export const DEFAULT_ORBIT_THETA = 0.62;
export const DEFAULT_ORBIT_PHI = 1.26;

interface Basis {
  dir: [number, number, number]; // del objetivo hacia el ojo
  right: [number, number, number];
  up: [number, number, number];
}

/** Reproduce la base de cámara de InternalOrbitController.update(). */
export function orbitBasis(theta: number, phi: number): Basis {
  const sp = Math.sin(phi);
  const dir: [number, number, number] = [sp * Math.sin(theta), Math.cos(phi), sp * Math.cos(theta)];
  const fwd: [number, number, number] = [-dir[0], -dir[1], -dir[2]];
  let rx = -fwd[2];
  let rz = fwd[0];
  const rl = Math.hypot(rx, rz) || 1;
  rx /= rl;
  rz /= rl;
  const up: [number, number, number] = [-rz * fwd[1], rz * fwd[0] - rx * fwd[2], rx * fwd[1]];
  return { dir, right: [rx, 0, rz], up };
}

function dot(a: readonly number[], x: number, y: number, z: number): number {
  return a[0]! * x + a[1]! * y + a[2]! * z;
}

/**
 * Devuelve true si todos los puntos quedan dentro del rectángulo seguro al
 * mirar desde la cámara descrita por (target, distance).
 */
export function pointsInsideSafeRect(
  points: ReadonlyArray<readonly [number, number, number]>,
  target: readonly [number, number, number],
  distance: number,
  aspect: number,
  fovDeg: number,
  margins: SafeFrameMargins,
  theta = DEFAULT_ORBIT_THETA,
  phi = DEFAULT_ORBIT_PHI,
  padding = 0,
): boolean {
  const b = orbitBasis(theta, phi);
  const tanV = Math.tan((fovDeg * Math.PI) / 360);
  const tanH = tanV * Math.max(0.05, aspect);
  const topLimit = 1 - 2 * margins.top;
  const bottomLimit = -1 + 2 * margins.bottom;
  const sideLimit = 1 - 2 * margins.side;
  const ex = target[0] + distance * b.dir[0];
  const ey = target[1] + distance * b.dir[1];
  const ez = target[2] + distance * b.dir[2];
  for (const p of points) {
    const rx = p[0] - ex;
    const ry = p[1] - ey;
    const rz = p[2] - ez;
    const depth = -dot(b.dir, rx, ry, rz);
    if (depth <= 1e-6) return false;
    const sx = dot(b.right, rx, ry, rz);
    const sy = dot(b.up, rx, ry, rz);
    const padX = padding / (depth * tanH);
    const padY = padding / (depth * tanV);
    const ndcX = sx / (depth * tanH);
    const ndcY = sy / (depth * tanV);
    if (Math.abs(ndcX) + padX > sideLimit) return false;
    if (ndcY + padY > topLimit) return false;
    if (ndcY - padY < bottomLimit) return false;
  }
  return true;
}

export function computeSafeFrame(input: SafeFrameInput): SafeFrameResult | null {
  const margins: SafeFrameMargins = { ...DEFAULT_SAFE_FRAME_MARGINS, ...(input.margins ?? {}) };
  const theta = input.theta ?? DEFAULT_ORBIT_THETA;
  const phi = input.phi ?? DEFAULT_ORBIT_PHI;
  const padding = input.padding ?? 0;
  const aspect = Number.isFinite(input.aspect) && input.aspect > 0 ? input.aspect : 16 / 9;
  const fovDeg = Number.isFinite(input.fovDeg) && input.fovDeg > 1 ? input.fovDeg : 52;

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const pts: Array<[number, number, number]> = [];
  for (let i = 0; i < input.nodeCount; i++) {
    if (input.skip?.(i)) continue;
    const x = input.positions[i * 3]!;
    const y = input.positions[i * 3 + 1]!;
    const z = input.positions[i * 3 + 2]!;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    pts.push([x, y, z]);
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  if (pts.length === 0) return null;

  const center: [number, number, number] = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
  let radius = 0;
  for (const p of pts) {
    const d = Math.hypot(p[0] - center[0], p[1] - center[1], p[2] - center[2]);
    if (d > radius) radius = d;
  }
  radius = Math.max(radius + padding, 1);

  const b = orbitBasis(theta, phi);
  const tanV = Math.tan((fovDeg * Math.PI) / 360);
  const tanH = tanV * aspect;
  const usableV = Math.max(0.2, 1 - margins.top - margins.bottom);
  const usableH = Math.max(0.2, 1 - 2 * margins.side);
  const halfAngle = Math.min(Math.atan(tanV * usableV), Math.atan(tanH * usableH));
  let distance = radius / Math.max(0.05, Math.sin(halfAngle));

  // Desplazar el objetivo a lo largo del "arriba" de cámara para centrar el
  // contenido en la banda segura (más margen arriba => contenido más abajo).
  const safeCenterNdc = margins.bottom - margins.top;
  const shift = -safeCenterNdc * distance * tanV;
  const target: [number, number, number] = [
    center[0] + shift * b.up[0],
    center[1] + shift * b.up[1],
    center[2] + shift * b.up[2],
  ];

  // Muestreo: basta con los puntos extremos; usar todos si son pocos, si no una muestra + extremos.
  let check = pts;
  if (pts.length > 6000) {
    const stride = Math.ceil(pts.length / 6000);
    check = pts.filter((_, i) => i % stride === 0);
    for (const p of pts) {
      if (p[0] === minX || p[0] === maxX || p[1] === minY || p[1] === maxY || p[2] === minZ || p[2] === maxZ) check.push(p);
    }
  }

  // Ajuste iterativo: la perspectiva hace que los puntos cercanos se proyecten más lejos del centro.
  for (let iter = 0; iter < 40; iter++) {
    if (pointsInsideSafeRect(check, target, distance, aspect, fovDeg, margins, theta, phi, padding)) break;
    distance *= 1.04;
    const s2 = -safeCenterNdc * distance * tanV;
    target[0] = center[0] + s2 * b.up[0];
    target[1] = center[1] + s2 * b.up[1];
    target[2] = center[2] + s2 * b.up[2];
  }

  return { target, distance, boundsCenter: center, radius, includedNodes: pts.length };
}
