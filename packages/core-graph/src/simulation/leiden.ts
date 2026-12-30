import { NodeFlag } from '../types';

/** Semilla determinista compartida entre arranque en frío y Re-simular caos. */
export const DEFAULT_SIM_SEED = 202610;

/**
 * Detección de comunidades emergentes mediante Leiden Jerárquico sobre CSR (Zero-GC).
 * Implementa las 3 fases:
 * 1. Fast Local Move (cola FIFO circular Int32Array)
 * 2. Refinement (conectividad interna garantizada vía BFS intra-comunidad)
 * 3. Aggregation (super-grafo para nivel Macro L1 y Meso L0)
 */

export interface LeidenLevelResult {
  communities: Int32Array;
  count: number;
  modularityQ: number;
}

export interface HierarchicalLeidenResult {
  clusterL0: Int32Array;
  countL0: number;
  clusterL1: Uint32Array;
  countL1: number;
  modularityQ: number;
}

export function createDeterministicRng(seed: number = DEFAULT_SIM_SEED): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Distribución esférica 3D determinista compartida entre arranque en frío y `CHAOS`
 * (nodos reales en radio 110, conceptos futuros en radio 165, respetando nodos `PINNED`).
 */
export function fillDeterministicSpherePositions(
  positions: Float32Array,
  nodeFlags: Uint8Array,
  nodeCount: number,
  seed: number = DEFAULT_SIM_SEED,
): void {
  const rng = createDeterministicRng(seed);
  for (let i = 0; i < nodeCount; i++) {
    const fl = nodeFlags[i] ?? 0;
    const isPinned = (fl & NodeFlag.PINNED) !== 0;
    const isFut = (fl & NodeFlag.FUTURE) !== 0;
    const u = rng() * 2 - 1;
    const th = rng() * Math.PI * 2;
    const rp = Math.sqrt(Math.max(0, 1 - u * u));
    const r = (isFut ? 165 : 110) * Math.cbrt(rng());
    if (isPinned) continue;
    positions[i * 3] = Math.cos(th) * rp * r;
    positions[i * 3 + 1] = u * r;
    positions[i * 3 + 2] = Math.sin(th) * rp * r;
  }
}

export function runLeidenSingleLevel(
  nodeCount: number,
  adjOffsets: Uint32Array,
  adjNeighbors: Uint32Array,
  adjWeights: Float32Array,
  gamma: number,
  rng: () => number,
  overrideNodeDegrees?: Float32Array,
  overrideTwoM?: number,
): LeidenLevelResult {
  const comm = new Int32Array(nodeCount);
  const deg = new Float32Array(nodeCount);
  let twoM = 0;

  if (overrideNodeDegrees && overrideTwoM && overrideTwoM > 0) {
    deg.set(overrideNodeDegrees);
    twoM = overrideTwoM;
    for (let i = 0; i < nodeCount; i++) comm[i] = i;
  } else {
    for (let i = 0; i < nodeCount; i++) {
      comm[i] = i;
      let d = 0;
      const start = adjOffsets[i]!;
      const end = adjOffsets[i + 1]!;
      for (let k = start; k < end; k++) {
        d += adjWeights[k]!;
      }
      deg[i] = d;
      twoM += d;
    }
  }

  if (twoM <= 0 || nodeCount === 0) {
    return { communities: comm, count: Math.max(1, nodeCount), modularityQ: 0 };
  }

  const commTot = new Float32Array(deg);

  // Cola circular FIFO determinista sin asignaciones
  const qCap = nodeCount + 1;
  const queue = new Int32Array(qCap);
  const inQueue = new Uint8Array(nodeCount);
  let qHead = 0;
  let qTail = 0;

  const order = new Int32Array(nodeCount);
  for (let i = 0; i < nodeCount; i++) order[i] = i;
  for (let i = nodeCount - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = order[i]!;
    order[i] = order[j]!;
    order[j] = tmp;
  }
  for (let i = 0; i < nodeCount; i++) {
    const node = order[i]!;
    queue[qTail] = node;
    qTail = (qTail + 1) % qCap;
    inQueue[node] = 1;
  }

  const neighCommW = new Float32Array(nodeCount);
  const touched = new Int32Array(nodeCount);
  const invTwoM = 1.0 / twoM;
  const invM = 2.0 / twoM;
  const epsQ = 1e-6;
  const maxMoves = nodeCount * 6;
  let moves = 0;

  // Fase 1: Fast Local Move
  while (qHead !== qTail && moves < maxMoves) {
    const u = queue[qHead]!;
    qHead = (qHead + 1) % qCap;
    inQueue[u] = 0;

    const ku = deg[u]!;
    if (ku <= 0) continue;

    const oldC = comm[u]!;
    let tCount = 0;
    const start = adjOffsets[u]!;
    const end = adjOffsets[u + 1]!;

    for (let k = start; k < end; k++) {
      const v = adjNeighbors[k]!;
      if (v === u) continue;
      const cv = comm[v]!;
      if (neighCommW[cv] === 0) {
        touched[tCount++] = cv;
      }
      neighCommW[cv] = neighCommW[cv]! + adjWeights[k]!;
    }

    const kiOld = neighCommW[oldC]!;
    commTot[oldC] = commTot[oldC]! - ku;

    let bestC = oldC;
    let bestGain = epsQ;

    for (let t = 0; t < tCount; t++) {
      const c = touched[t]!;
      const kiC = neighCommW[c]!;
      const gain =
        (kiC - kiOld) * invM -
        gamma * ku * (commTot[c]! - commTot[oldC]!) * invTwoM * invTwoM;
      if (gain > bestGain) {
        bestGain = gain;
        bestC = c;
      }
      neighCommW[c] = 0;
    }
    neighCommW[oldC] = 0;

    commTot[bestC] = commTot[bestC]! + ku;
    if (bestC !== oldC) {
      comm[u] = bestC;
      moves++;
      for (let k = start; k < end; k++) {
        const v = adjNeighbors[k]!;
        if (comm[v] !== bestC && inQueue[v] === 0) {
          queue[qTail] = v;
          qTail = (qTail + 1) % qCap;
          inQueue[v] = 1;
        }
      }
    }
  }

  // Fase 2: Refinamiento por conectividad interna (BFS intra-comunidad)
  const visited = new Uint8Array(nodeCount);
  const bfsQ = new Int32Array(nodeCount);
  const refined = new Int32Array(nodeCount);
  let nextId = 0;

  for (let i = 0; i < nodeCount; i++) {
    if (visited[i] !== 0) continue;
    const targetC = comm[i]!;
    let h = 0;
    let t = 0;
    bfsQ[t++] = i;
    visited[i] = 1;
    refined[i] = nextId;

    while (h < t) {
      const u = bfsQ[h++]!;
      const start = adjOffsets[u]!;
      const end = adjOffsets[u + 1]!;
      for (let k = start; k < end; k++) {
        const v = adjNeighbors[k]!;
        if (visited[v] === 0 && comm[v] === targetC) {
          visited[v] = 1;
          refined[v] = nextId;
          bfsQ[t++] = v;
        }
      }
    }
    nextId++;
  }

  // Modularidad Q exacta sobre partición refinada
  const inW = new Float32Array(nextId);
  const totW = new Float32Array(nextId);
  for (let i = 0; i < nodeCount; i++) {
    const ci = refined[i]!;
    totW[ci] = totW[ci]! + deg[i]!;
    const start = adjOffsets[i]!;
    const end = adjOffsets[i + 1]!;
    for (let k = start; k < end; k++) {
      if (refined[adjNeighbors[k]!] === ci) {
        inW[ci] = inW[ci]! + adjWeights[k]!;
      }
    }
  }

  let Q = 0;
  for (let c = 0; c < nextId; c++) {
    const frac = totW[c]! * invTwoM;
    Q += inW[c]! * invTwoM - frac * frac;
  }

  return { communities: refined, count: nextId, modularityQ: Q };
}

/**
 * Ejecuta Leiden jerárquico en 2 resoluciones:
 * - Nivel Meso `L0` (`gamma0` ≈ 1.60) para sub-núcleos y HEB
 * - Nivel Macro `L1` (`gamma1` ≈ 0.75) compactado hasta `maxMacroClusters` (≤ 15) para HUD y ROI
 */
export function runHierarchicalLeiden(
  realCount: number,
  realAdjOffsets: Uint32Array,
  realAdjNeighbors: Uint32Array,
  realAdjWeights: Float32Array,
  gamma1 = 0.75,
  gamma0 = 1.60,
  seed = 1337,
  maxMacroClusters = 14,
): HierarchicalLeidenResult {
  if (realCount === 0) {
    return {
      clusterL0: new Int32Array(0),
      countL0: 0,
      clusterL1: new Uint32Array(0),
      countL1: 1,
      modularityQ: 0,
    };
  }

  const rng = createDeterministicRng(seed);

  // Nivel Meso L0
  const l0 = runLeidenSingleLevel(
    realCount,
    realAdjOffsets,
    realAdjNeighbors,
    realAdjWeights,
    gamma0,
    rng,
  );
  const k0 = l0.count;

  // Fase 3: Agregación jerárquica exacta (preservando masa/grado real de cada super-nodo y twoM original)
  const edgeMap = new Map<number, number>();
  const superTotDeg = new Float32Array(k0);
  let origTwoM = 0;
  for (let u = 0; u < realCount; u++) {
    const cu = l0.communities[u]!;
    const start = realAdjOffsets[u]!;
    const end = realAdjOffsets[u + 1]!;
    for (let k = start; k < end; k++) {
      const w = realAdjWeights[k]!;
      superTotDeg[cu] = superTotDeg[cu]! + w;
      origTwoM += w;
      const v = realAdjNeighbors[k]!;
      if (v <= u) continue;
      const cv = l0.communities[v]!;
      if (cu === cv) continue;
      const a = cu < cv ? cu : cv;
      const b = cu < cv ? cv : cu;
      const key = a * k0 + b;
      edgeMap.set(key, (edgeMap.get(key) ?? 0) + w);
    }
  }

  const sDeg = new Uint32Array(k0);
  edgeMap.forEach((_, key) => {
    const a = Math.floor(key / k0);
    const b = key % k0;
    sDeg[a] = sDeg[a]! + 1;
    sDeg[b] = sDeg[b]! + 1;
  });

  const sOff = new Uint32Array(k0 + 1);
  for (let i = 0; i < k0; i++) sOff[i + 1] = sOff[i]! + sDeg[i]!;

  const sNei = new Uint32Array(sOff[k0]!);
  const sW = new Float32Array(sOff[k0]!);
  const cur = new Uint32Array(sOff.subarray(0, k0));

  edgeMap.forEach((w, key) => {
    const a = Math.floor(key / k0);
    const b = key % k0;
    const pa = cur[a]!;
    cur[a] = pa + 1;
    sNei[pa] = b;
    sW[pa] = w;

    const pb = cur[b]!;
    cur[b] = pb + 1;
    sNei[pb] = a;
    sW[pb] = w;
  });

  // Nivel Macro L1 exacto sobre el super-grafo (conservando superTotDeg y origTwoM)
  const l1Agg = runLeidenSingleLevel(
    k0,
    sOff,
    sNei,
    sW,
    gamma1,
    rng,
    superTotDeg,
    origTwoM,
  );
  const useL0Fallback = l1Agg.count < 2 && k0 >= 2;
  const rawCount = useL0Fallback ? k0 : l1Agg.count;
  const rawL1 = new Uint32Array(realCount);
  const counts = new Uint32Array(rawCount);

  for (let i = 0; i < realCount; i++) {
    const c = useL0Fallback
      ? l0.communities[i]!
      : l1Agg.communities[l0.communities[i]!]!;
    rawL1[i] = c;
    counts[c] = counts[c]! + 1;
  }

  // Compactar micro-comunidades al máximo soportado por los uniformes GPU (slot 15 reservado para [[?]])
  const order = Array.from({ length: rawCount }, (_, idx) => idx).sort(
    (a, b) => counts[b]! - counts[a]!,
  );
  const maxMacro = Math.max(1, Math.min(maxMacroClusters, order.length));
  const remap = new Int32Array(rawCount);
  remap.fill(-1);
  for (let k = 0; k < maxMacro; k++) {
    remap[order[k]!] = k;
  }

  const finalL1 = new Uint32Array(realCount);
  for (let i = 0; i < realCount; i++) {
    const mapped = remap[rawL1[i]!]!;
    finalL1[i] = mapped >= 0 ? mapped : maxMacro - 1;
  }

  // Modularidad Q exacta sobre finalL1
  let twoM = 0;
  const inW = new Float32Array(maxMacro);
  const totW = new Float32Array(maxMacro);
  for (let u = 0; u < realCount; u++) {
    const cu = finalL1[u]!;
    const start = realAdjOffsets[u]!;
    const end = realAdjOffsets[u + 1]!;
    for (let k = start; k < end; k++) {
      const w = realAdjWeights[k]!;
      twoM += w;
      totW[cu] = totW[cu]! + w;
      if (finalL1[realAdjNeighbors[k]!] === cu) {
        inW[cu] = inW[cu]! + w;
      }
    }
  }

  let Q = 0;
  if (twoM > 0) {
    const invTwoM = 1.0 / twoM;
    for (let c = 0; c < maxMacro; c++) {
      const frac = totW[c]! * invTwoM;
      Q += inW[c]! * invTwoM - frac * frac;
    }
  }

  return {
    clusterL0: l0.communities,
    countL0: k0,
    clusterL1: finalL1,
    countL1: maxMacro,
    modularityQ: Q,
  };
}

export interface RecursiveLeidenSplitOptions {
  seed?: number;
  maxClusters?: number;
  oversizedFraction?: number;
  gamma?: number;
  maxDepth?: number;
}

export interface RecursiveLeidenSplitResult {
  clusterL1: Uint32Array;
  countL1: number;
  splitCount: number;
}

/**
 * Parte comunidades L1 sobredimensionadas con Leiden intra-comunidad.
 * Determinista, sin hemisferios artificiales: la variedad emerge del subgrafo real.
 */
export function runRecursiveLeidenSplit(
  nodeCount: number,
  adjOffsets: Uint32Array,
  adjNeighbors: Uint32Array,
  adjWeights: Float32Array,
  clusterL1: Uint32Array,
  countL1: number,
  options: RecursiveLeidenSplitOptions = {},
): RecursiveLeidenSplitResult {
  const maxClusters = Math.max(1, Math.min(15, options.maxClusters ?? 14));
  const oversizedFraction = options.oversizedFraction ?? 0.28;
  const gamma = options.gamma ?? 1.35;
  const maxDepth = options.maxDepth ?? 3;
  const seed = options.seed ?? 1337;

  const labels = new Uint32Array(nodeCount);
  for (let i = 0; i < nodeCount; i++) labels[i] = clusterL1[i] ?? 0;

  let currentCount = Math.max(1, countL1);
  let splitCount = 0;

  for (let depth = 0; depth < maxDepth; depth++) {
    const sizes = new Uint32Array(Math.max(currentCount, maxClusters));
    for (let i = 0; i < nodeCount; i++) {
      const c = labels[i]!;
      if (c < sizes.length) sizes[c] = sizes[c]! + 1;
    }

    let target = -1;
    let targetSize = 0;
    const minSize = Math.max(8, Math.ceil(nodeCount * oversizedFraction));
    for (let c = 0; c < currentCount; c++) {
      if (sizes[c]! >= minSize && sizes[c]! > targetSize) {
        target = c;
        targetSize = sizes[c]!;
      }
    }
    if (target < 0) break;

    if (currentCount >= maxClusters) {
      let donor = -1;
      let donorSize = nodeCount + 1;
      for (let c = 0; c < currentCount; c++) {
        if (c === target || sizes[c]! <= 0) continue;
        if (sizes[c]! < donorSize) {
          donor = c;
          donorSize = sizes[c]!;
        }
      }
      if (donor < 0) break;
      let host = -1;
      let hostSize = nodeCount + 1;
      for (let c = 0; c < currentCount; c++) {
        if (c === target || c === donor || sizes[c]! <= 0) continue;
        if (sizes[c]! < hostSize) {
          host = c;
          hostSize = sizes[c]!;
        }
      }
      if (host < 0) break;
      for (let i = 0; i < nodeCount; i++) {
        if (labels[i] === donor) labels[i] = host;
      }
      const compacted = compactClusterIds(labels, currentCount, maxClusters);
      labels.set(compacted.ids);
      currentCount = compacted.count;
      sizes.fill(0);
      target = -1;
      targetSize = 0;
      for (let i = 0; i < nodeCount; i++) {
        const c = labels[i]!;
        if (c < sizes.length) sizes[c] = sizes[c]! + 1;
      }
      for (let c = 0; c < currentCount; c++) {
        if (sizes[c]! >= minSize && sizes[c]! > targetSize) {
          target = c;
          targetSize = sizes[c]!;
        }
      }
      if (target < 0) break;
    }

    const members: number[] = [];
    for (let i = 0; i < nodeCount; i++) {
      if (labels[i] === target) members.push(i);
    }
    if (members.length < 8) break;

    const sub = extractInducedCsr(members, adjOffsets, adjNeighbors, adjWeights);
    const rng = createDeterministicRng(seed + 9176 + target * 31 + depth * 101);
    const local = runLeidenSingleLevel(
      members.length,
      sub.offsets,
      sub.neighbors,
      sub.weights,
      gamma + depth * 0.12,
      rng,
    );
    if (local.count < 2) break;

    const childSizes = new Uint32Array(local.count);
    for (let i = 0; i < members.length; i++) {
      childSizes[local.communities[i]!] = childSizes[local.communities[i]!]! + 1;
    }
    let largestChild = 0;
    let viableChildren = 0;
    for (let c = 0; c < local.count; c++) {
      if (childSizes[c]! > largestChild) largestChild = childSizes[c]!;
      if (childSizes[c]! >= 3) viableChildren++;
    }
    if (viableChildren < 2 || largestChild >= members.length) break;

    const remapChild = new Int32Array(local.count);
    remapChild.fill(-1);
    remapChild[0] = target;
    let nextId = currentCount;
    const room = maxClusters - currentCount;
    let assignedNew = 0;
    const childOrder = Array.from({ length: local.count }, (_, i) => i).sort(
      (a, b) => childSizes[b]! - childSizes[a]! || a - b,
    );
    remapChild[childOrder[0]!] = target;
    for (let k = 1; k < childOrder.length; k++) {
      const child = childOrder[k]!;
      if (childSizes[child]! < 3) {
        remapChild[child] = target;
        continue;
      }
      if (assignedNew < room) {
        remapChild[child] = nextId++;
        assignedNew++;
      } else {
        remapChild[child] = target;
      }
    }
    if (assignedNew === 0) break;

    for (let i = 0; i < members.length; i++) {
      labels[members[i]!] = remapChild[local.communities[i]!]!;
    }
    currentCount = nextId;
    splitCount++;
  }

  const compacted = compactClusterIds(labels, currentCount, maxClusters);
  return {
    clusterL1: compacted.ids,
    countL1: compacted.count,
    splitCount,
  };
}

function extractInducedCsr(
  members: number[],
  adjOffsets: Uint32Array,
  adjNeighbors: Uint32Array,
  adjWeights: Float32Array,
): { offsets: Uint32Array; neighbors: Uint32Array; weights: Float32Array } {
  const n = members.length;
  const localOf = new Int32Array(Math.max(...members, 0) + 1);
  localOf.fill(-1);
  for (let i = 0; i < n; i++) localOf[members[i]!] = i;

  const deg = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    const u = members[i]!;
    const start = adjOffsets[u]!;
    const end = adjOffsets[u + 1]!;
    for (let k = start; k < end; k++) {
      const v = adjNeighbors[k]!;
      if (v < localOf.length && localOf[v]! >= 0) deg[i] = deg[i]! + 1;
    }
  }

  const offsets = new Uint32Array(n + 1);
  for (let i = 0; i < n; i++) offsets[i + 1] = offsets[i]! + deg[i]!;
  const neighbors = new Uint32Array(offsets[n]!);
  const weights = new Float32Array(offsets[n]!);
  const cursor = new Uint32Array(offsets.subarray(0, n));
  for (let i = 0; i < n; i++) {
    const u = members[i]!;
    const start = adjOffsets[u]!;
    const end = adjOffsets[u + 1]!;
    for (let k = start; k < end; k++) {
      const v = adjNeighbors[k]!;
      const lv = v < localOf.length ? localOf[v]! : -1;
      if (lv < 0) continue;
      const p = cursor[i]!;
      cursor[i] = p + 1;
      neighbors[p] = lv;
      weights[p] = adjWeights[k]!;
    }
  }
  return { offsets, neighbors, weights };
}

function compactClusterIds(
  labels: Uint32Array,
  count: number,
  maxClusters: number,
): { ids: Uint32Array; count: number } {
  const sizes = new Uint32Array(count);
  for (let i = 0; i < labels.length; i++) {
    const c = labels[i]!;
    if (c < count) sizes[c] = sizes[c]! + 1;
  }
  const order = Array.from({ length: count }, (_, i) => i)
    .filter((c) => sizes[c]! > 0)
    .sort((a, b) => sizes[b]! - sizes[a]! || a - b);
  const keep = Math.max(1, Math.min(maxClusters, order.length));
  const remap = new Int32Array(count);
  remap.fill(-1);
  for (let k = 0; k < keep; k++) remap[order[k]!] = k;
  const ids = new Uint32Array(labels.length);
  for (let i = 0; i < labels.length; i++) {
    const mapped = remap[labels[i]!]!;
    ids[i] = mapped >= 0 ? mapped : keep - 1;
  }
  return { ids, count: keep };
}
