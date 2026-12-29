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

export function createDeterministicRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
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
  let curCount = useL0Fallback ? k0 : l1Agg.count;
  const rawL1 = new Uint32Array(realCount);

  for (let i = 0; i < realCount; i++) {
    rawL1[i] = useL0Fallback
      ? l0.communities[i]!
      : l1Agg.communities[l0.communities[i]!]!;
  }

  // Fase 4: Desdoblamiento recursivo sensible al límite de resolución (Fortunato-Barthélemy).
  // Si un macro-campo absorbe > 13% del grafo y contiene sub-comunidades con modularidad interna real
  // (Q_sub >= 0.14 y masa sustancial), se desdobla limpiamente en campos centrales legítimos.
  const targetMacro = Math.min(maxMacroClusters, Math.max(6, Math.min(13, Math.round(Math.sqrt(realCount) * 0.24))));
  const minSubSize = Math.max(18, Math.floor(realCount * 0.024));
  const oversizeThreshold = Math.max(minSubSize * 2 + 8, Math.floor(realCount * 0.13));
  const indivisible = new Set<number>();

  const countActiveSubstantial = (labels: Uint32Array, numC: number): { sizes: Uint32Array; substantial: number } => {
    const sizes = new Uint32Array(numC);
    for (let i = 0; i < realCount; i++) sizes[labels[i]!] = sizes[labels[i]!]! + 1;
    let substantial = 0;
    for (let c = 0; c < numC; c++) {
      if (sizes[c]! >= minSubSize) substantial++;
    }
    return { sizes, substantial };
  };

  for (let round = 0; round < 16; round++) {
    const { sizes, substantial } = countActiveSubstantial(rawL1, curCount);
    if (substantial >= targetMacro) break;

    let bigC = -1;
    let bigSize = 0;
    for (let c = 0; c < curCount; c++) {
      const sz = sizes[c]!;
      if (sz >= oversizeThreshold && sz > bigSize && !indivisible.has(c)) {
        bigSize = sz;
        bigC = c;
      }
    }
    if (bigC < 0) break;

    // Construir subgrafo CSR estrictamente inducido sobre los nodos de `bigC`
    const members = new Int32Array(bigSize);
    const localMap = new Int32Array(realCount);
    localMap.fill(-1);
    let mIdx = 0;
    for (let i = 0; i < realCount; i++) {
      if (rawL1[i] === bigC) {
        localMap[i] = mIdx;
        members[mIdx++] = i;
      }
    }

    const subDeg = new Uint32Array(bigSize);
    for (let lu = 0; lu < bigSize; lu++) {
      const u = members[lu]!;
      const s = realAdjOffsets[u]!;
      const e = realAdjOffsets[u + 1]!;
      let d = 0;
      for (let k = s; k < e; k++) {
        if (localMap[realAdjNeighbors[k]!]! >= 0) d++;
      }
      subDeg[lu] = d;
    }

    const subOff = new Uint32Array(bigSize + 1);
    for (let lu = 0; lu < bigSize; lu++) subOff[lu + 1] = subOff[lu]! + subDeg[lu]!;
    const totalSubHalf = subOff[bigSize]!;
    if (totalSubHalf < bigSize) {
      indivisible.add(bigC);
      continue;
    }

    const subNei = new Uint32Array(totalSubHalf);
    const subW = new Float32Array(totalSubHalf);
    const subCur = new Uint32Array(subOff.subarray(0, bigSize));
    for (let lu = 0; lu < bigSize; lu++) {
      const u = members[lu]!;
      const s = realAdjOffsets[u]!;
      const e = realAdjOffsets[u + 1]!;
      for (let k = s; k < e; k++) {
        const lv = localMap[realAdjNeighbors[k]!]!;
        if (lv >= 0) {
          const p = subCur[lu]!;
          subCur[lu] = p + 1;
          subNei[p] = lv;
          subW[p] = realAdjWeights[k]!;
        }
      }
    }

    const gammaSub = Math.max(1.25, gamma1 * 1.35);
    const subRes = runLeidenSingleLevel(bigSize, subOff, subNei, subW, gammaSub, rng);
    if (subRes.count < 2 || subRes.modularityQ < 0.14) {
      indivisible.add(bigC);
      continue;
    }

    const subSizes = new Uint32Array(subRes.count);
    for (let lu = 0; lu < bigSize; lu++) {
      subSizes[subRes.communities[lu]!] = subSizes[subRes.communities[lu]!]! + 1;
    }

    const subOrder = Array.from({ length: subRes.count }, (_, idx) => idx).sort(
      (a, b) => subSizes[b]! - subSizes[a]!,
    );
    const maxNewParts = Math.min(3, Math.max(2, targetMacro - substantial + 1));
    const keptSubs: number[] = [];
    for (let j = 0; j < subOrder.length && keptSubs.length < maxNewParts; j++) {
      const sc = subOrder[j]!;
      if (subSizes[sc]! >= minSubSize) keptSubs.push(sc);
    }

    if (keptSubs.length < 2) {
      indivisible.add(bigC);
      continue;
    }

    // Asignar sub-comunidades principales a IDs globales (reutilizando `bigC` para la mayor)
    const subToGlobal = new Int32Array(subRes.count);
    subToGlobal.fill(-1);
    subToGlobal[keptSubs[0]!] = bigC;
    for (let j = 1; j < keptSubs.length; j++) {
      subToGlobal[keptSubs[j]!] = curCount++;
    }

    // Absorber micro-subcomunidades residuales de `bigC` en su sub-comunidad hermana más conectada
    const subToKeptW = new Float32Array(keptSubs.length);
    for (let j = 0; j < subOrder.length; j++) {
      const sc = subOrder[j]!;
      if (subToGlobal[sc]! >= 0) continue;
      subToKeptW.fill(0);
      for (let lu = 0; lu < bigSize; lu++) {
        if (subRes.communities[lu] !== sc) continue;
        const s = subOff[lu]!;
        const e = subOff[lu + 1]!;
        for (let k = s; k < e; k++) {
          const nbSc = subRes.communities[subNei[k]!]!;
          const g = subToGlobal[nbSc]!;
          if (g >= 0) {
            const slot = g === bigC ? 0 : keptSubs.findIndex((ks) => subToGlobal[ks] === g);
            if (slot >= 0) subToKeptW[slot] = subToKeptW[slot]! + subW[k]!;
          }
        }
      }
      let bestSlot = 0;
      let bestW = -1;
      for (let slot = 0; slot < keptSubs.length; slot++) {
        if (subToKeptW[slot]! > bestW) {
          bestW = subToKeptW[slot]!;
          bestSlot = slot;
        }
      }
      subToGlobal[sc] = subToGlobal[keptSubs[bestSlot]!]!;
    }

    for (let lu = 0; lu < bigSize; lu++) {
      rawL1[members[lu]!] = subToGlobal[subRes.communities[lu]!]!;
    }
  }

  // Fase 5: Absorción de micro-esquirlas (< 1.2% del grafo) en su campo vecino más conectado
  // y compactación al máximo soportado por GPU (slot 15 reservado para [[?]])
  const counts = new Uint32Array(curCount);
  for (let i = 0; i < realCount; i++) {
    counts[rawL1[i]!] = counts[rawL1[i]!]! + 1;
  }

  const minMacroSize = Math.max(12, Math.floor(realCount * 0.012));
  const order = Array.from({ length: curCount }, (_, idx) => idx)
    .filter((idx) => counts[idx]! > 0)
    .sort((a, b) => counts[b]! - counts[a]!);

  const keptMacro: number[] = [];
  for (let i = 0; i < order.length && keptMacro.length < maxMacroClusters; i++) {
    const c = order[i]!;
    if (counts[c]! >= minMacroSize || keptMacro.length < 2) {
      keptMacro.push(c);
    }
  }
  const maxMacro = Math.max(1, keptMacro.length);
  const remap = new Int32Array(curCount);
  remap.fill(-1);
  for (let k = 0; k < maxMacro; k++) {
    remap[keptMacro[k]!] = k;
  }

  // Para comunidades absorbidas, encontrar el campo destino con mayor afinidad de aristas
  const affW = new Float32Array(maxMacro);
  for (let i = 0; i < order.length; i++) {
    const c = order[i]!;
    if (remap[c]! >= 0) continue;
    affW.fill(0);
    for (let u = 0; u < realCount; u++) {
      if (rawL1[u] !== c) continue;
      const s = realAdjOffsets[u]!;
      const e = realAdjOffsets[u + 1]!;
      for (let k = s; k < e; k++) {
        const nbM = remap[rawL1[realAdjNeighbors[k]!]!]!;
        if (nbM >= 0) affW[nbM] = affW[nbM]! + realAdjWeights[k]!;
      }
    }
    let bestM = maxMacro - 1;
    let bestW = -1;
    for (let m = 0; m < maxMacro; m++) {
      if (affW[m]! > bestW) {
        bestW = affW[m]!;
        bestM = m;
      }
    }
    remap[c] = bestM;
  }

  const finalL1 = new Uint32Array(realCount);
  for (let i = 0; i < realCount; i++) {
    const mapped = remap[rawL1[i]!]!;
    finalL1[i] = mapped >= 0 ? mapped : 0;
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
