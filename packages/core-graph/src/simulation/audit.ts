import type { AuditReport, Vec3Tuple } from '../types';
import type { FlatOctreePool } from './octree';

export interface AuditInput {
  nodeCount: number;
  realCount: number;
  realNodeIndices: Uint32Array;
  realIndexMap: Int32Array;
  positions: Float32Array;
  masses: Float32Array;
  nodeFlags: Uint8Array;
  realAdjOffsets: Uint32Array;
  realAdjNeighbors: Uint32Array;
  realAdjWeights: Float32Array;
  modularityQ: number;
  vaultCenter: Vec3Tuple;
  octree: FlatOctreePool;
}

/**
 * Métricas de Auditoría Topológica (< 40 ms para 15,000 nodos):
 * 1. Modularidad Q (objetivo ≥ 0.40)
 * 2. Correlación de Spearman ρ entre distancia de grafo y distancia 3D (objetivo ≥ 0.55)
 * 3. Preservación de vecindario Recall@10 reutilizando FlatOctreePool (objetivo ≥ 0.50)
 * 4. Índice de separación de Hubs H_sep (objetivo ≥ 0.18)
 */
export function runTopologicalAudit(input: AuditInput): AuditReport {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const {
    nodeCount,
    realCount,
    realNodeIndices,
    realIndexMap,
    positions,
    masses,
    nodeFlags,
    realAdjOffsets,
    realAdjNeighbors,
    realAdjWeights,
    modularityQ,
    vaultCenter,
    octree,
  } = input;

  if (realCount < 4) {
    return {
      modularityQ,
      spearmanRho: 1,
      recallAt10: 1,
      hubSeparation: 1,
      computeMs: 0,
    };
  }

  octree.build(positions, masses, nodeFlags, nodeCount);

  // 1. Spearman rho sobre hasta 48 landmarks estratificados
  const landmarkCount = Math.min(48, realCount);
  const stepL = Math.max(1, Math.floor(realCount / landmarkCount));
  const gDists: number[] = [];
  const eDists: number[] = [];
  const distArr = new Float32Array(realCount);
  const qArr = new Int32Array(realCount);

  for (let s = 0; s < landmarkCount; s++) {
    const srcReal = (s * stepL) % realCount;
    distArr.fill(-1);
    let qH = 0;
    let qT = 0;
    distArr[srcReal] = 0;
    qArr[qT++] = srcReal;

    while (qH < qT) {
      const u = qArr[qH++]!;
      const du = distArr[u]!;
      if (du > 8.0) continue;
      const start = realAdjOffsets[u]!;
      const end = realAdjOffsets[u + 1]!;
      for (let k = start; k < end; k++) {
        const v = realAdjNeighbors[k]!;
        if (distArr[v]! < 0) {
          distArr[v] = du + 1.0 / (realAdjWeights[k]! + 0.05);
          qArr[qT++] = v;
        }
      }
    }

    const srcGlobal = realNodeIndices[srcReal]!;
    const sx = positions[srcGlobal * 3]!;
    const sy = positions[srcGlobal * 3 + 1]!;
    const sz = positions[srcGlobal * 3 + 2]!;
    const sampleStride = Math.max(1, Math.floor(realCount / 125));

    for (let vReal = s; vReal < realCount; vReal += sampleStride) {
      if (vReal === srcReal || distArr[vReal]! <= 0) continue;
      const vGlobal = realNodeIndices[vReal]!;
      gDists.push(distArr[vReal]!);
      eDists.push(
        Math.hypot(
          positions[vGlobal * 3]! - sx,
          positions[vGlobal * 3 + 1]! - sy,
          positions[vGlobal * 3 + 2]! - sz,
        ),
      );
    }
  }

  const spearmanRho = Math.max(-1, Math.min(1, computeSpearman(gDists, eDists)));

  // 2. Recall@10 usando consulta k-NN en FlatOctreePool
  const Knn = 10;
  const outIdx = new Int32Array(Knn);
  const outD2 = new Float32Array(Knn);
  const sampleLoc = Math.min(300, realCount);
  const strideLoc = Math.max(1, Math.floor(realCount / sampleLoc));
  let recallSum = 0;
  let recallCnt = 0;
  const hopSet = new Set<number>();

  for (let rIdx = 0; rIdx < realCount; rIdx += strideLoc) {
    const start = realAdjOffsets[rIdx]!;
    const end = realAdjOffsets[rIdx + 1]!;
    if (start === end) continue;

    hopSet.clear();
    for (let k = start; k < end; k++) {
      const vReal = realAdjNeighbors[k]!;
      hopSet.add(vReal);
      const s2 = realAdjOffsets[vReal]!;
      const e2 = realAdjOffsets[vReal + 1]!;
      for (let k2 = s2; k2 < e2; k2++) {
        hopSet.add(realAdjNeighbors[k2]!);
      }
    }

    const globalIdx = realNodeIndices[rIdx]!;
    const found = octree.findKNearest(globalIdx, positions, Knn, outIdx, outD2);
    let hits = 0;
    for (let j = 0; j < found; j++) {
      const foundReal = realIndexMap[outIdx[j]!]!;
      if (foundReal >= 0 && hopSet.has(foundReal)) hits++;
    }
    recallSum += hits / Math.max(1, Math.min(Knn, hopSet.size));
    recallCnt++;
  }
  const recallAt10 = recallCnt > 0 ? recallSum / recallCnt : 0;

  // 3. Separación de Hubs H_sep = promedio(minDist entre Top-2% hubs) / R50
  const [vcX, vcY, vcZ] = vaultCenter;
  const radiiList = new Float32Array(realCount);
  for (let rIdx = 0; rIdx < realCount; rIdx++) {
    const gi = realNodeIndices[rIdx]!;
    radiiList[rIdx] = Math.hypot(
      positions[gi * 3]! - vcX,
      positions[gi * 3 + 1]! - vcY,
      positions[gi * 3 + 2]! - vcZ,
    );
  }
  radiiList.sort();
  const r50 = radiiList[Math.floor(realCount * 0.5)] || 1;

  const hubCount = Math.max(4, Math.min(realCount, Math.floor(realCount * 0.02)));
  const topHubs = Array.from({ length: realCount }, (_, idx) => realNodeIndices[idx]!)
    .sort((a, b) => masses[b]! - masses[a]!)
    .slice(0, hubCount);

  let minDistSum = 0;
  for (let a = 0; a < topHubs.length; a++) {
    const ia = topHubs[a]!;
    let minD = Infinity;
    for (let b = 0; b < topHubs.length; b++) {
      if (a === b) continue;
      const ib = topHubs[b]!;
      const d = Math.hypot(
        positions[ia * 3]! - positions[ib * 3]!,
        positions[ia * 3 + 1]! - positions[ib * 3 + 1]!,
        positions[ia * 3 + 2]! - positions[ib * 3 + 2]!,
      );
      if (d < minD) minD = d;
    }
    if (Number.isFinite(minD)) minDistSum += minD;
  }
  const hubSeparation = minDistSum / Math.max(1, topHubs.length) / r50;

  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return {
    modularityQ,
    spearmanRho,
    recallAt10,
    hubSeparation,
    computeMs: Math.max(0, Math.round(now - t0)),
  };
}

function computeSpearman(a: number[], b: number[]): number {
  const n = a.length;
  if (n < 10) return 0;

  const toRanks = (arr: number[]): Float32Array => {
    const idx = Array.from({ length: n }, (_, i) => i).sort(
      (i, j) => (arr[i] ?? 0) - (arr[j] ?? 0),
    );
    const ranks = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      ranks[idx[i]!] = i + 1;
    }
    return ranks;
  };

  const ra = toRanks(a);
  const rb = toRanks(b);
  let d2Sum = 0;
  for (let i = 0; i < n; i++) {
    const d = ra[i]! - rb[i]!;
    d2Sum += d * d;
  }
  return 1 - (6 * d2Sum) / (n * (n * n - 1));
}
