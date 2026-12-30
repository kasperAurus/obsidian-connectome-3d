import { EdgeKindFlag, NodeFlag, type CsrAdjacency, type GraphSimulationBuffers } from '../types';
import { computeRealDegrees, isLeafNode } from '../simulation/leaf-orbits';

export const MACRO_CAM_DIST = 190;
export const MACRO_THIN_FAR = 420;
export const LEAF_EDGE_META_BIT = 1 << 16;

export interface EdgePriorityInput {
  edgeCount: number;
  nodeCount: number;
  edgeSources: Uint32Array;
  edgeTargets: Uint32Array;
  edgeWeights: Float32Array;
  edgeKindFlags: Uint8Array;
  nodeFlags: Uint8Array;
  clusterL1: Uint32Array;
  degrees: Uint32Array;
}

function isHub(flags: Uint8Array, i: number): boolean {
  return ((flags[i] ?? 0) & NodeFlag.HUB) !== 0;
}

export function isLeafEdge(
  u: number,
  v: number,
  degrees: Uint32Array,
  nodeFlags: Uint8Array,
): boolean {
  return isLeafNode(nodeFlags[u] ?? 0, degrees[u] ?? 0) || isLeafNode(nodeFlags[v] ?? 0, degrees[v] ?? 0);
}

/**
 * Prioridad de dibujo: troncos (peso alto, inter-cluster, hubs) primero;
 * capilares de hoja de bajo peso al final. Empate por índice de arista.
 */
export function edgeDrawPriority(e: number, input: EdgePriorityInput): number {
  const u = input.edgeSources[e]!;
  const v = input.edgeTargets[e]!;
  const w = input.edgeWeights[e]!;
  const inter = (input.clusterL1[u] ?? 0) !== (input.clusterL1[v] ?? 0) ? 1 : 0;
  const hub = isHub(input.nodeFlags, u) || isHub(input.nodeFlags, v) ? 1 : 0;
  const leaf = isLeafEdge(u, v, input.degrees, input.nodeFlags) ? 1 : 0;
  const future = ((input.edgeKindFlags[e] ?? 0) & EdgeKindFlag.FUTURE_LINK) !== 0 ? 1 : 0;
  return w * 8 + inter * 3.2 + hub * 2.1 - leaf * 4.4 - future * 0.4;
}

export function computeEdgeDrawOrder(input: EdgePriorityInput): Uint32Array {
  const E = input.edgeCount;
  const order = new Uint32Array(E);
  if (E === 0) return order;

  // Cuantiza el score a buckets enteros y ordena de forma estable (score desc, índice asc).
  const KEY_SCALE = 1000;
  const KEY_BIAS = 16;
  let maxKey = 0;
  const keys = new Uint32Array(E);
  for (let e = 0; e < E; e++) {
    const q = Math.max(0, Math.round((edgeDrawPriority(e, input) + KEY_BIAS) * KEY_SCALE));
    keys[e] = q;
    if (q > maxKey) maxKey = q;
  }

  const counts = new Uint32Array(maxKey + 1);
  for (let e = 0; e < E; e++) counts[keys[e]!] = counts[keys[e]!]! + 1;

  // Prefijo exclusivo desde el bucket más alto (troncos primero).
  let sum = 0;
  for (let k = maxKey; k >= 0; k--) {
    const c = counts[k]!;
    counts[k] = sum;
    sum += c;
  }

  for (let e = 0; e < E; e++) {
    const k = keys[e]!;
    const dst = counts[k]!;
    order[dst] = e;
    counts[k] = dst + 1;
  }
  return order;
}

export function fillDegreesForPriority(
  buffers: GraphSimulationBuffers,
  csr: CsrAdjacency,
  outDegrees: Uint32Array,
): void {
  computeRealDegrees(
    buffers.nodeCount,
    csr,
    buffers.nodeFlags,
    buffers.edgeKindFlags,
    outDegrees,
  );
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-8, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export function macroMinEdgeWeight(
  minEdgeWeight: number,
  edgeThinning: number,
  camDist: number,
): number {
  if (camDist <= MACRO_CAM_DIST) return minEdgeWeight;
  const t = smoothstep(MACRO_CAM_DIST, MACRO_THIN_FAR, camDist);
  return minEdgeWeight + (0.25 * edgeThinning) * t;
}

export interface ThinningQuery {
  camDist: number;
  minEdgeWeight: number;
  edgeThinning: number;
  weight: number;
  leafEdge: boolean;
  focused: boolean;
  path: boolean;
  roi: boolean;
  future: boolean;
}

/** Micro no descarta extras; Macro solo capilares de hoja no enfocados. */
export function shouldDiscardMacroEdge(q: ThinningQuery): boolean {
  if (q.future || q.focused || q.path || q.roi) return false;
  if (q.camDist <= MACRO_CAM_DIST) return false;
  if (!q.leafEdge) return false;
  return q.weight < macroMinEdgeWeight(q.minEdgeWeight, q.edgeThinning, q.camDist);
}

/**
 * Prefijo visible tras ordenar por prioridad: recorta la cola de capilares
 * bajo el umbral Macro. No recorta si hay overlay de foco/ruta/ROI.
 */
export function visiblePriorityPrefix(
  order: Uint32Array,
  budget: number,
  camDist: number,
  minEdgeWeight: number,
  edgeThinning: number,
  weights: Float32Array,
  leafFlags: Uint8Array,
  keepAll: boolean,
): number {
  const cap = Math.max(0, Math.min(budget, order.length));
  if (keepAll || camDist <= MACRO_CAM_DIST) return cap;
  const wMin = macroMinEdgeWeight(minEdgeWeight, edgeThinning, camDist);
  let n = cap;
  while (n > 0) {
    const e = order[n - 1]!;
    if ((leafFlags[e] ?? 0) === 0) break;
    if ((weights[e] ?? 0) >= wMin) break;
    n--;
  }
  return n;
}

export function extractFrustumPlanes(viewProj: Float32Array, outPlanes: Float32Array): void {
  const m = viewProj;
  // Gribb-Hartmann: planos en espacio mundo a partir de la matriz view-proj.
  const row = (r: number, c: number): number => m[c * 4 + r]!;
  const setPlane = (i: number, a: number, b: number, c: number, d: number): void => {
    const len = Math.hypot(a, b, c) || 1;
    outPlanes[i * 4] = a / len;
    outPlanes[i * 4 + 1] = b / len;
    outPlanes[i * 4 + 2] = c / len;
    outPlanes[i * 4 + 3] = d / len;
  };
  setPlane(0, row(3, 0) + row(0, 0), row(3, 1) + row(0, 1), row(3, 2) + row(0, 2), row(3, 3) + row(0, 3));
  setPlane(1, row(3, 0) - row(0, 0), row(3, 1) - row(0, 1), row(3, 2) - row(0, 2), row(3, 3) - row(0, 3));
  setPlane(2, row(3, 0) + row(1, 0), row(3, 1) + row(1, 1), row(3, 2) + row(1, 2), row(3, 3) + row(1, 3));
  setPlane(3, row(3, 0) - row(1, 0), row(3, 1) - row(1, 1), row(3, 2) - row(1, 2), row(3, 3) - row(1, 3));
  setPlane(4, row(3, 0) + row(2, 0), row(3, 1) + row(2, 1), row(3, 2) + row(2, 2), row(3, 3) + row(2, 3));
  setPlane(5, row(3, 0) - row(2, 0), row(3, 1) - row(2, 1), row(3, 2) - row(2, 2), row(3, 3) - row(2, 3));
}

/** Factor de emisividad `n^{-0.6}` para un haz de cardinalidad `n`. */
export function bundleDensityFactor(nBundle: number): number {
  const n = Math.max(1, nBundle);
  return Math.pow(n, -0.6);
}

/**
 * Proxy determinista de cardinalidad de haz por arista:
 * cuenta del par `(L1_u, L1_v)` (o L0) más peso de grado en los extremos.
 */
export function computeBundleDensityFactors(
  edgeCount: number,
  edgeSources: Uint32Array,
  edgeTargets: Uint32Array,
  clusterL1: Uint32Array,
  clusterL0: Uint32Array,
  degrees: Uint32Array,
  outDensity: Float32Array,
  outFiberClass?: Float32Array,
): void {
  let maxC = 0;
  for (let i = 0; i < clusterL1.length; i++) {
    const a = clusterL1[i] ?? 0;
    const b = clusterL0[i] ?? 0;
    if (a > maxC) maxC = a;
    if (b > maxC) maxC = b;
  }
  const stride = Math.max(1, maxC + 1);
  const pairCount = new Uint32Array(stride * stride);

  const pairIndex = (a: number, b: number): number => {
    const lo = a < b ? a : b;
    const hi = a < b ? b : a;
    return lo * stride + hi;
  };

  for (let e = 0; e < edgeCount; e++) {
    const u = edgeSources[e]!;
    const v = edgeTargets[e]!;
    const l1u = clusterL1[u] ?? 0;
    const l1v = clusterL1[v] ?? 0;
    pairCount[pairIndex(l1u, l1v)] = pairCount[pairIndex(l1u, l1v)]! + 1;
  }

  for (let e = 0; e < edgeCount; e++) {
    const u = edgeSources[e]!;
    const v = edgeTargets[e]!;
    const l1u = clusterL1[u] ?? 0;
    const l1v = clusterL1[v] ?? 0;
    const l0u = clusterL0[u] ?? l1u;
    const l0v = clusterL0[v] ?? l1v;
    const nPair = pairCount[pairIndex(l1u, l1v)] ?? 1;
    const deg = 0.5 * ((degrees[u] ?? 1) + (degrees[v] ?? 1));
    const nBundle = Math.max(1, nPair * (0.72 + 0.28 * Math.log1p(deg)));
    outDensity[e] = bundleDensityFactor(nBundle);

    if (outFiberClass) {
      const intra = l0u === l0v || l1u === l1v;
      outFiberClass[e] = intra ? 0 : 1;
    }
  }
}

/** Segmentos de teselación según longitud y curvatura (16 / 24 / 32). */
export function geometricLodSegments(
  chordLen: number,
  curvature: number,
  bundling: number,
  macro: boolean,
): 16 | 24 | 32 {
  if (macro) return 16;
  const curve = Math.max(0, curvature) * (0.65 + 0.35 * Math.max(0, bundling));
  if (chordLen >= 78 || (chordLen >= 42 && curve >= 1.55)) return 32;
  return 24;
}

export const HUB_HOP_CAP = 8;
export const HUB_HOP_UNREACHED = 255;

/**
 * BFS multi-fuente desde hubs (o los nodos de mayor grado si no hay hubs).
 * Determinista, O(V+E), hops acotados a `HUB_HOP_CAP`.
 */
export function computeHubHopDistances(
  nodeCount: number,
  csr: CsrAdjacency,
  nodeFlags: Uint8Array,
  degrees: Uint32Array,
  outHop: Uint8Array,
  maxHops = HUB_HOP_CAP,
): void {
  const N = nodeCount;
  outHop.fill(HUB_HOP_UNREACHED);
  if (N === 0) return;

  const seeds: number[] = [];
  for (let i = 0; i < N; i++) {
    if (((nodeFlags[i] ?? 0) & NodeFlag.HUB) !== 0) seeds.push(i);
  }
  if (seeds.length === 0) {
    let best = 0;
    let bestDeg = -1;
    for (let i = 0; i < N; i++) {
      const d = degrees[i] ?? 0;
      if (d > bestDeg || (d === bestDeg && i < best)) {
        bestDeg = d;
        best = i;
      }
    }
    seeds.push(best);
  }
  seeds.sort((a, b) => a - b);

  const queue = new Uint32Array(N);
  let qh = 0;
  let qt = 0;
  for (let s = 0; s < seeds.length; s++) {
    const i = seeds[s]!;
    if (outHop[i] === 0) continue;
    outHop[i] = 0;
    queue[qt++] = i;
  }

  const cap = Math.max(1, Math.min(16, maxHops | 0));
  while (qh < qt) {
    const u = queue[qh++]!;
    const hu = outHop[u]!;
    if (hu >= cap) continue;
    const begin = csr.offsets[u] ?? 0;
    const end = csr.offsets[u + 1] ?? begin;
    for (let k = begin; k < end; k++) {
      const v = csr.neighbors[k]!;
      if (v >= N) continue;
      if (outHop[v]! <= hu + 1) continue;
      outHop[v] = hu + 1;
      queue[qt++] = v;
    }
  }
}

/** Empaqueta hops de extremos: `hopSrc + hopDst * 0.1` (hops 0–8). */
export function packEdgeHopAttrib(hopSrc: number, hopDst: number): number {
  const hs = hopSrc >= HUB_HOP_UNREACHED ? HUB_HOP_CAP : Math.min(HUB_HOP_CAP, hopSrc);
  const hd = hopDst >= HUB_HOP_UNREACHED ? HUB_HOP_CAP : Math.min(HUB_HOP_CAP, hopDst);
  return hs + hd * 0.1;
}

export function fillEdgeHopAttribs(
  edgeCount: number,
  edgeSources: Uint32Array,
  edgeTargets: Uint32Array,
  nodeHop: Uint8Array,
  outPacked: Float32Array,
): void {
  for (let e = 0; e < edgeCount; e++) {
    const u = edgeSources[e]!;
    const v = edgeTargets[e]!;
    outPacked[e] = packEdgeHopAttrib(nodeHop[u] ?? HUB_HOP_UNREACHED, nodeHop[v] ?? HUB_HOP_UNREACHED);
  }
}

export function copyEdgeP0P1(
  order: Uint32Array,
  sources: Uint32Array,
  targets: Uint32Array,
  positions: Float32Array,
  outP0: Float32Array,
  outP1: Float32Array,
): void {
  const E = order.length;
  for (let i = 0; i < E; i++) {
    const e = order[i]!;
    const s3 = sources[e]! * 3;
    const t3 = targets[e]! * 3;
    const i3 = i * 3;
    outP0[i3] = positions[s3]!;
    outP0[i3 + 1] = positions[s3 + 1]!;
    outP0[i3 + 2] = positions[s3 + 2]!;
    outP1[i3] = positions[t3]!;
    outP1[i3 + 1] = positions[t3 + 1]!;
    outP1[i3 + 2] = positions[t3 + 2]!;
  }
}
