import type { GraphDataset } from '../types';

/** Posiciones visibles: overlay Galaxia si existe, si no el layout físico. */
export function getDisplayPositions(dataset: GraphDataset): Float32Array {
  const vis = dataset.visualPositions;
  if (vis && vis.length === dataset.buffers.nodePositions.length) return vis;
  return dataset.buffers.nodePositions;
}

export function getDisplayControlPoints(dataset: GraphDataset): Float32Array {
  const vis = dataset.visualControlPoints;
  if (vis && vis.length === dataset.buffers.edgeControlPoints.length) return vis;
  return dataset.buffers.edgeControlPoints;
}

export function getDisplayControlPoints2(dataset: GraphDataset): Float32Array {
  const vis = dataset.visualControlPoints2;
  const src = dataset.buffers.edgeControlPoints2;
  if (vis && src && vis.length === src.length) return vis;
  if (src && src.length === dataset.buffers.edgeControlPoints.length) return src;
  return getDisplayControlPoints(dataset);
}

/**
 * Modo visual aditivo Galaxia Estelar.
 * Reubica centroides de comunidad sobre brazos espirales logarítmicos
 * conservando offsets intra-cluster del layout físico (nunca muta `positions`).
 */

export interface GalaxyLayoutInput {
  nodeCount: number;
  positions: Float32Array;
  clusterIds: Uint32Array;
  clusterCount: number;
  outPositions: Float32Array;
  outCentroids?: Float32Array;
  edgeCount?: number;
  edgeSources?: Uint32Array;
  edgeTargets?: Uint32Array;
  edgeControlPoints?: Float32Array;
  outControlPoints?: Float32Array;
  edgeControlPoints2?: Float32Array;
  outControlPoints2?: Float32Array;
}

export interface GalaxyFidelityInput {
  nodeCount: number;
  positions: Float32Array;
  clusterIds: Uint32Array;
  edgeSources: Uint32Array;
  edgeTargets: Uint32Array;
  edgeWeights: Float32Array;
}

export function applyGalaxiaEstelarLayout(input: GalaxyLayoutInput): void {
  const { nodeCount, positions, clusterIds, clusterCount, outPositions } = input;
  if (nodeCount <= 0) return;

  const K = Math.max(1, clusterCount);
  const cx = new Float32Array(K);
  const cy = new Float32Array(K);
  const cz = new Float32Array(K);
  const counts = new Uint32Array(K);

  let vaultX = 0;
  let vaultY = 0;
  let vaultZ = 0;
  for (let i = 0; i < nodeCount; i++) {
    const i3 = i * 3;
    vaultX += positions[i3]!;
    vaultY += positions[i3 + 1]!;
    vaultZ += positions[i3 + 2]!;
    const cid = clusterIds[i]!;
    if (cid >= K) continue;
    cx[cid] = cx[cid]! + positions[i3]!;
    cy[cid] = cy[cid]! + positions[i3 + 1]!;
    cz[cid] = cz[cid]! + positions[i3 + 2]!;
    counts[cid] = counts[cid]! + 1;
  }
  vaultX /= nodeCount;
  vaultY /= nodeCount;
  vaultZ /= nodeCount;

  const order: number[] = [];
  for (let k = 0; k < K; k++) {
    if (counts[k]! > 0) {
      const inv = 1 / counts[k]!;
      cx[k] = cx[k]! * inv;
      cy[k] = cy[k]! * inv;
      cz[k] = cz[k]! * inv;
      order.push(k);
    }
  }

  order.sort((a, b) => {
    const aa = Math.atan2(cy[a]! - vaultY, cx[a]! - vaultX);
    const bb = Math.atan2(cy[b]! - vaultY, cx[b]! - vaultX);
    return aa - bb || a - b;
  });

  let rms = 0;
  for (let i = 0; i < nodeCount; i++) {
    const dx = positions[i * 3]! - vaultX;
    const dy = positions[i * 3 + 1]! - vaultY;
    const dz = positions[i * 3 + 2]! - vaultZ;
    rms += dx * dx + dy * dy + dz * dz;
  }
  const layoutRadius = Math.max(48, Math.sqrt(rms / nodeCount) * 1.35);

  const armCount = Math.max(2, Math.min(4, Math.round(Math.sqrt(order.length))));
  const nx = new Float32Array(K);
  const ny = new Float32Array(K);
  const nz = new Float32Array(K);
  const golden = Math.PI * (3 - Math.sqrt(5));

  for (let r = 0; r < order.length; r++) {
    const k = order[r]!;
    const arm = r % armCount;
    const t = (Math.floor(r / armCount) + 0.35) / Math.max(1, Math.ceil(order.length / armCount));
    const theta = arm * ((Math.PI * 2) / armCount) + t * 3.55 + golden * 0.15;
    const radius = layoutRadius * (0.22 + 0.92 * t);
    nx[k] = vaultX + Math.cos(theta) * radius;
    ny[k] = vaultY + Math.sin(theta) * radius * 0.58;
    nz[k] = vaultZ + (arm - (armCount - 1) * 0.5) * (layoutRadius * 0.045) + (cz[k]! - vaultZ) * 0.12;
  }

  if (input.outCentroids && input.outCentroids.length >= K * 3) {
    for (let k = 0; k < K; k++) {
      input.outCentroids[k * 3] = counts[k]! > 0 ? nx[k]! : cx[k]!;
      input.outCentroids[k * 3 + 1] = counts[k]! > 0 ? ny[k]! : cy[k]!;
      input.outCentroids[k * 3 + 2] = counts[k]! > 0 ? nz[k]! : cz[k]!;
    }
  }

  const intraScale = 0.46;
  for (let i = 0; i < nodeCount; i++) {
    const i3 = i * 3;
    const cid = clusterIds[i]!;
    if (cid >= K || counts[cid]! === 0) {
      outPositions[i3] = positions[i3]!;
      outPositions[i3 + 1] = positions[i3 + 1]!;
      outPositions[i3 + 2] = positions[i3 + 2]!;
      continue;
    }
    outPositions[i3] = nx[cid]! + (positions[i3]! - cx[cid]!) * intraScale;
    outPositions[i3 + 1] = ny[cid]! + (positions[i3 + 1]! - cy[cid]!) * intraScale;
    outPositions[i3 + 2] = nz[cid]! + (positions[i3 + 2]! - cz[cid]!) * intraScale;
  }

  const edgeCount = input.edgeCount ?? 0;
  const edgeSources = input.edgeSources;
  const edgeControlPoints = input.edgeControlPoints;
  const outControlPoints = input.outControlPoints;
  if (
    edgeCount > 0 &&
    edgeSources &&
    edgeControlPoints &&
    outControlPoints &&
    outControlPoints.length >= edgeCount * 3
  ) {
    for (let e = 0; e < edgeCount; e++) {
      const src = edgeSources[e]!;
      const dst = input.edgeTargets ? input.edgeTargets[e]! : src;
      const c0 = src < nodeCount ? clusterIds[src]! : 0;
      const c1 = dst < nodeCount ? clusterIds[dst]! : c0;
      const e3 = e * 3;
      const use0 = c0 < K && counts[c0]! > 0;
      const use1 = c1 < K && counts[c1]! > 0;
      if (!use0 && !use1) {
        outControlPoints[e3] = edgeControlPoints[e3]!;
        outControlPoints[e3 + 1] = edgeControlPoints[e3 + 1]!;
        outControlPoints[e3 + 2] = edgeControlPoints[e3 + 2]!;
        continue;
      }
      const a = use0 ? c0 : c1;
      const b = use1 ? c1 : c0;
      const ox = (cx[a]! + cx[b]!) * 0.5;
      const oy = (cy[a]! + cy[b]!) * 0.5;
      const oz = (cz[a]! + cz[b]!) * 0.5;
      const px = (nx[a]! + nx[b]!) * 0.5;
      const py = (ny[a]! + ny[b]!) * 0.5;
      const pz = (nz[a]! + nz[b]!) * 0.5;
      outControlPoints[e3] = px + (edgeControlPoints[e3]! - ox) * intraScale;
      outControlPoints[e3 + 1] = py + (edgeControlPoints[e3 + 1]! - oy) * intraScale;
      outControlPoints[e3 + 2] = pz + (edgeControlPoints[e3 + 2]! - oz) * intraScale;
    }
  }

  const edgeControlPoints2 = input.edgeControlPoints2;
  const outControlPoints2 = input.outControlPoints2;
  if (
    edgeCount > 0 &&
    edgeSources &&
    edgeControlPoints2 &&
    outControlPoints2 &&
    outControlPoints2.length >= edgeCount * 3
  ) {
    for (let e = 0; e < edgeCount; e++) {
      const src = edgeSources[e]!;
      const dst = input.edgeTargets ? input.edgeTargets[e]! : src;
      const c0 = src < nodeCount ? clusterIds[src]! : 0;
      const c1 = dst < nodeCount ? clusterIds[dst]! : c0;
      const e3 = e * 3;
      const use0 = c0 < K && counts[c0]! > 0;
      const use1 = c1 < K && counts[c1]! > 0;
      if (!use0 && !use1) {
        outControlPoints2[e3] = edgeControlPoints2[e3]!;
        outControlPoints2[e3 + 1] = edgeControlPoints2[e3 + 1]!;
        outControlPoints2[e3 + 2] = edgeControlPoints2[e3 + 2]!;
        continue;
      }
      const a = use0 ? c0 : c1;
      const b = use1 ? c1 : c0;
      const ox = (cx[a]! + cx[b]!) * 0.5;
      const oy = (cy[a]! + cy[b]!) * 0.5;
      const oz = (cz[a]! + cz[b]!) * 0.5;
      const px = (nx[a]! + nx[b]!) * 0.5;
      const py = (ny[a]! + ny[b]!) * 0.5;
      const pz = (nz[a]! + nz[b]!) * 0.5;
      outControlPoints2[e3] = px + (edgeControlPoints2[e3]! - ox) * intraScale;
      outControlPoints2[e3 + 1] = py + (edgeControlPoints2[e3 + 1]! - oy) * intraScale;
      outControlPoints2[e3 + 2] = pz + (edgeControlPoints2[e3 + 2]! - oz) * intraScale;
    }
  }
}

/**
 * Spearman ρ entre afinidad grafo/cluster y proximidad 3D.
 * Afinidad alta + distancia baja ⇒ ρ positivo. Objetivo ≥ 0.50.
 */
export function computeGalaxySemanticFidelity(input: GalaxyFidelityInput): number {
  const { nodeCount, positions, clusterIds, edgeSources, edgeTargets, edgeWeights } = input;
  if (nodeCount < 8) return 1;

  const pairKey = (a: number, b: number): number => (a < b ? a * nodeCount + b : b * nodeCount + a);
  const edgeW = new Map<number, number>();
  for (let e = 0; e < edgeSources.length; e++) {
    const a = edgeSources[e]!;
    const b = edgeTargets[e]!;
    if (a === b || a >= nodeCount || b >= nodeCount) continue;
    const key = pairKey(a, b);
    const w = edgeWeights[e] ?? 0;
    edgeW.set(key, Math.max(edgeW.get(key) ?? 0, w));
  }

  const affinity: number[] = [];
  const proximity: number[] = [];
  const stride = Math.max(1, Math.floor(nodeCount / 48));

  for (let i = 0; i < nodeCount; i += stride) {
    const ix = positions[i * 3]!;
    const iy = positions[i * 3 + 1]!;
    const iz = positions[i * 3 + 2]!;
    const ci = clusterIds[i]!;
    for (let j = i + 1; j < nodeCount; j += stride) {
      const same = ci === clusterIds[j]! ? 1 : 0;
      const w = edgeW.get(pairKey(i, j)) ?? 0;
      const aff = same * 0.72 + w * 0.28;
      const dist = Math.hypot(
        positions[j * 3]! - ix,
        positions[j * 3 + 1]! - iy,
        positions[j * 3 + 2]! - iz,
      );
      affinity.push(aff);
      proximity.push(1 / (1 + dist));
    }
  }

  return computeSpearman(affinity, proximity);
}

function computeSpearman(a: number[], b: number[]): number {
  const n = a.length;
  if (n < 10) return 0;

  const rankOf = (arr: number[]): Float64Array => {
    const idx = Array.from({ length: n }, (_, i) => i).sort((i, j) => (arr[i] ?? 0) - (arr[j] ?? 0));
    const ranks = new Float64Array(n);
    let i = 0;
    while (i < n) {
      let j = i;
      const vi = arr[idx[i]!] ?? 0;
      while (j + 1 < n && (arr[idx[j + 1]!] ?? 0) === vi) j++;
      const avg = (i + j) * 0.5 + 1;
      for (let k = i; k <= j; k++) ranks[idx[k]!] = avg;
      i = j + 1;
    }
    return ranks;
  };

  const ra = rankOf(a);
  const rb = rankOf(b);
  let sumA = 0;
  let sumB = 0;
  for (let i = 0; i < n; i++) {
    sumA += ra[i]!;
    sumB += rb[i]!;
  }
  const meanA = sumA / n;
  const meanB = sumB / n;
  let num = 0;
  let denA = 0;
  let denB = 0;
  for (let i = 0; i < n; i++) {
    const da = ra[i]! - meanA;
    const db = rb[i]! - meanB;
    num += da * db;
    denA += da * da;
    denB += db * db;
  }
  const den = Math.sqrt(denA * denB);
  if (den <= 1e-12) return 0;
  return Math.max(-1, Math.min(1, num / den));
}
