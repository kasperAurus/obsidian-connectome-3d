import type { GraphFilterState, GraphThemeConfig } from '../types';

export const HOLO_RING_SEGMENTS = 64;
export const HOLO_RING_MAX_CLUSTERS = 15;
export const HOLO_RING_COUNT = 3;
export const MACRO_RING_NEAR = 190;
export const MACRO_RING_FAR = 300;

export interface Phase3cUniformValues {
  uHubHierarchy: number;
  uSynapticPulse: number;
  uHoloRings: number;
  uDepthAtten: number;
  uBloom: number;
  uBloomThreshold: number;
}

function clamp01(x: number): number {
  return Math.max(0, Math.min(1, x));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / Math.max(1e-8, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/** Centralidad a partir del radio visual (`aMeta.x`). */
export function hubCentrality(radius: number): number {
  return clamp01((radius - 0.52) / 1.10);
}

/** Peso de hub: `max(c, isHub ? 0.85 : 0, BRIDGE ? 0.55 : 0)`. */
export function hubWeight(radius: number, isHub: boolean, isBridge: boolean): number {
  const c = hubCentrality(radius);
  return Math.max(c, isHub ? 0.85 : 0, isBridge ? 0.55 : 0);
}

/**
 * Opacidad de anillo Macro:
 * `uHoloRings * 0.22 * smoothstep(190, 300, camDist) * clusterVisible`.
 * Vale 0 en Meso/Micro (`camDist <= 190`).
 */
export function holoRingOpacity(camDist: number, holoRings: number, clusterVisible = 1): number {
  const rings = Math.max(0, holoRings);
  const vis = Math.max(0, clusterVisible);
  return rings * 0.22 * smoothstep(MACRO_RING_NEAR, MACRO_RING_FAR, camDist) * vis;
}

/** Radio de anillo: usa `clusterRadii[k]` o `1.25 * distancia media nodo→centroide`. */
export function resolveClusterRingRadius(clusterRadius: number, meanNodeCentroidDist: number): number {
  if (clusterRadius > 1e-6) return clusterRadius;
  return 1.25 * Math.max(0, meanNodeCentroidDist);
}

/** Distancia media nodo→centroide por cluster (0 si el cluster no tiene miembros). */
export function computeMeanNodeCentroidDistance(
  nodeCount: number,
  positions: Float32Array,
  clusterIds: Uint32Array,
  centroids: Float32Array,
  clusterCount: number,
): Float32Array {
  const n = Math.max(0, Math.min(16, clusterCount));
  const sum = new Float32Array(16);
  const count = new Float32Array(16);
  for (let i = 0; i < nodeCount; i++) {
    const k = Math.min(15, clusterIds[i] ?? 0);
    const cx = centroids[k * 3] ?? 0;
    const cy = centroids[k * 3 + 1] ?? 0;
    const cz = centroids[k * 3 + 2] ?? 0;
    const dx = (positions[i * 3] ?? 0) - cx;
    const dy = (positions[i * 3 + 1] ?? 0) - cy;
    const dz = (positions[i * 3 + 2] ?? 0) - cz;
    sum[k] = (sum[k] ?? 0) + Math.hypot(dx, dy, dz);
    count[k] = (count[k] ?? 0) + 1;
  }
  const out = new Float32Array(16);
  for (let k = 0; k < 16; k++) {
    const c = count[k] ?? 0;
    out[k] = c > 0 ? (sum[k] ?? 0) / c : 0;
  }
  void n;
  return out;
}

/** Uniformes Fase 3C. Con todos los controles a 0 replica Fase 3B. */
export function phase3cUniformValues(
  theme: GraphThemeConfig,
  filters?: Pick<GraphFilterState, 'showSynapticPulses'>,
): Phase3cUniformValues {
  const pulsesOn = filters?.showSynapticPulses !== false;
  return {
    uHubHierarchy: Math.max(0, theme.hubHierarchy ?? 0.60),
    uSynapticPulse: pulsesOn ? Math.max(0, theme.synapticPulse ?? 0.45) : 0,
    uHoloRings: Math.max(0, theme.holoRings ?? 0.50),
    uDepthAtten: Math.max(0, theme.depthAttenuation ?? 0.45),
    uBloom: Math.max(0, theme.bloom ?? 0.40),
    uBloomThreshold: theme.bloomThreshold ?? 0.85,
  };
}

const TILT = (60 * Math.PI) / 180;
const COS_T = Math.cos(TILT);
const SIN_T = Math.sin(TILT);

function ringPoint(ring: number, angle: number, radius: number, out: Float32Array, offset: number): void {
  const c = Math.cos(angle) * radius;
  const s = Math.sin(angle) * radius;
  if (ring === 0) {
    out[offset] = c;
    out[offset + 1] = s;
    out[offset + 2] = 0;
  } else if (ring === 1) {
    out[offset] = c;
    out[offset + 1] = s * COS_T;
    out[offset + 2] = s * SIN_T;
  } else {
    out[offset] = c * COS_T;
    out[offset + 1] = s;
    out[offset + 2] = c * SIN_T;
  }
}

/**
 * Construye vértices `LINES` de anillos holográficos.
 * Layout por vértice: `x,y,z, r,g,b, angle, alpha` (8 floats).
 * Devuelve el número de vértices escritos.
 */
export function fillHoloRingVertices(
  out: Float32Array,
  clusterCount: number,
  centroids: Float32Array,
  colors: Float32Array,
  radii: Float32Array,
  visible: Float32Array,
  camDist: number,
  holoRings: number,
): number {
  const maxK = Math.min(HOLO_RING_MAX_CLUSTERS, Math.max(0, clusterCount), 15);
  const segs = HOLO_RING_SEGMENTS;
  let vert = 0;
  const p0 = new Float32Array(3);
  const p1 = new Float32Array(3);
  for (let k = 0; k < maxK; k++) {
    const opacity = holoRingOpacity(camDist, holoRings, visible[k] ?? 1);
    if (opacity <= 1e-5) continue;
    const radius = (radii[k] ?? 0) * 1.15;
    if (radius <= 1e-5) continue;
    const cx = centroids[k * 3] ?? 0;
    const cy = centroids[k * 3 + 1] ?? 0;
    const cz = centroids[k * 3 + 2] ?? 0;
    const cr = (colors[k * 3] ?? 0.45) * 0.8;
    const cg = (colors[k * 3 + 1] ?? 0.45) * 0.8;
    const cb = (colors[k * 3 + 2] ?? 0.45) * 0.8;
    for (let ring = 0; ring < HOLO_RING_COUNT; ring++) {
      for (let s = 0; s < segs; s++) {
        const a0 = (s / segs) * Math.PI * 2;
        const a1 = ((s + 1) / segs) * Math.PI * 2;
        ringPoint(ring, a0, radius, p0, 0);
        ringPoint(ring, a1, radius, p1, 0);
        const write = (p: Float32Array, angle: number): void => {
          const o = vert * 8;
          if (o + 7 >= out.length) return;
          out[o] = cx + p[0]!;
          out[o + 1] = cy + p[1]!;
          out[o + 2] = cz + p[2]!;
          out[o + 3] = cr;
          out[o + 4] = cg;
          out[o + 5] = cb;
          out[o + 6] = angle;
          out[o + 7] = opacity;
          vert++;
        };
        write(p0, a0);
        write(p1, a1);
      }
    }
  }
  return vert;
}

export const HOLO_RING_VERTEX_STRIDE = 8;
export const HOLO_RING_MAX_VERTS = HOLO_RING_MAX_CLUSTERS * HOLO_RING_COUNT * HOLO_RING_SEGMENTS * 2;
