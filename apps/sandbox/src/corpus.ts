import {
  AuxNodeFlag,
  DEFAULT_SIM_SEED,
  DEFAULT_THEME_CONFIG,
  EdgeKindFlag,
  NodeFlag,
  allocateSimulationBuffers,
  fillEdgeRelTypes,
  buildCsrAndMasses,
  createDeterministicRng,
  fillDeterministicSpherePositions,
  hexToRgbNormalized,
  sparsifyCompositeEdges,
  type FieldCluster,
  type GraphDataset,
  type GraphEdge,
  type GraphNode,
  type RawPairSignal,
  classIndexOf,
} from '@core-graph';

const TOPIC_NAMES = [
  'Sistemas',
  'Software',
  'Neuro',
  'Filosofía',
  'Proyectos',
  'Lecturas',
  'Diseño',
  'IA',
  'Estrategia',
  'Escritura',
] as const;

const NOTE_PREFIXES = [
  'MOC',
  'Nota',
  'Concepto',
  'Modelo',
  'Síntesis',
  'Tesis',
  'Patrón',
  'Guía',
] as const;

/**
 * Genera un corpus sintético orgánico en nube caótica 3D inicial (sin hemisferios ni centroides impuestos)
 * con matriz de afinidad compuesta `W`, hubs tipo ley de potencias, periferia y conceptos futuros `[[?]]`.
 */
export function generateOrganicCorpus(totalNodes: number, seed = DEFAULT_SIM_SEED): GraphDataset {
  const rng = createDeterministicRng(seed);
  const futureCount = Math.max(24, Math.round(totalNodes * 0.06));
  const realCount = Math.max(10, totalNodes - futureCount);
  const latentTopics = TOPIC_NAMES.length;

  const nodes: GraphNode[] = [];
  const topicOf = new Uint8Array(totalNodes);
  const nodeFlags = new Uint8Array(totalNodes);
  const nodeAuxFlags = new Uint8Array(totalNodes);
  const infoDensity = new Float32Array(totalNodes);
  const recency = new Float32Array(totalNodes);
  const initialPos = new Float32Array(totalNodes * 3);

  const topicMembers: number[][] = Array.from({ length: latentTopics }, () => []);
  const topicHubs: number[][] = Array.from({ length: latentTopics }, () => []);

  for (let i = 0; i < realCount; i++) {
    const u = rng() * 2 - 1;
    const th = rng() * Math.PI * 2;
    const rp = Math.sqrt(Math.max(0, 1 - u * u));
    const r = 110 * Math.cbrt(rng());
    initialPos[i * 3] = Math.cos(th) * rp * r;
    initialPos[i * 3 + 1] = u * r;
    initialPos[i * 3 + 2] = Math.sin(th) * rp * r;

    const tp = Math.floor(Math.pow(rng(), 1.15) * latentTopics) % latentTopics;
    topicOf[i] = tp;
    topicMembers[tp]!.push(i);

    const topicName = TOPIC_NAMES[tp]!;
    const roll = rng();
    let label: string;
    let isHub = false;

    if (roll < 0.018) {
      nodeFlags[i] = NodeFlag.HUB;
      infoDensity[i] = 0.76 + rng() * 0.24;
      recency[i] = 0.45 + rng() * 0.55;
      topicHubs[tp]!.push(i);
      label = `MOC ${topicName} ${i + 1}`;
      isHub = true;
    } else if (roll < 0.22) {
      infoDensity[i] = 0.40 + rng() * 0.35;
      recency[i] = Math.pow(rng(), 0.75);
      if (rng() < 0.22) topicHubs[tp]!.push(i);
      label = `${NOTE_PREFIXES[i % NOTE_PREFIXES.length]!} ${topicName} ${i + 1}`;
    } else if (roll > 0.94) {
      nodeAuxFlags[i] = AuxNodeFlag.PERIPHERAL;
      infoDensity[i] = 0.05 + rng() * 0.16;
      recency[i] = rng() * 0.6;
      label = `Semilla ${topicName} ${i + 1}`;
    } else {
      infoDensity[i] = 0.15 + rng() * 0.36;
      recency[i] = Math.pow(rng(), 1.15);
      label = `${NOTE_PREFIXES[(i + 2) % NOTE_PREFIXES.length]!} ${topicName} ${i + 1}`;
    }

    const ontologyClass = inferSandboxClass(label, isHub);
    nodes.push({
      index: i,
      id: `note:${i + 1}`,
      label,
      clusterId: tp,
      domain: topicName,
      tags: [`#${topicName.toLowerCase()}`, isHub ? '#moc' : '#atomica'],
      degree: 0,
      isHub,
      recency: recency[i],
      infoDensity: infoDensity[i],
      ontologyClass,
      classIndex: classIndexOf(ontologyClass),
    });
  }

  for (let i = realCount; i < totalNodes; i++) {
    const u = rng() * 2 - 1;
    const th = rng() * Math.PI * 2;
    const rp = Math.sqrt(Math.max(0, 1 - u * u));
    const r = 165 + rng() * 35;
    initialPos[i * 3] = Math.cos(th) * rp * r;
    initialPos[i * 3 + 1] = u * r;
    initialPos[i * 3 + 2] = Math.sin(th) * rp * r;

    const tp = Math.floor(rng() * latentTopics);
    topicOf[i] = tp;
    nodeFlags[i] = NodeFlag.FUTURE;
    infoDensity[i] = 0.08;
    recency[i] = 0.92;

    const topicName = TOPIC_NAMES[tp]!;
    nodes.push({
      index: i,
      id: `future:${i - realCount + 1}`,
      label: `[[Futuro ${topicName} ${i - realCount + 1}]]`,
      clusterId: 15,
      domain: 'Futuros',
      tags: ['#futuro'],
      degree: 0,
      isFuture: true,
      recency: 0.92,
      infoDensity: 0.08,
      ontologyClass: 'concept',
      classIndex: 7,
    });
  }

  // Construir señales compuestas sin duplicados
  const pairMap = new Map<number, RawPairSignal>();
  const upsertPair = (
    a: number,
    b: number,
    explicit: boolean,
    embed: boolean,
    recip: boolean,
    cocit: number,
    tagCos: number,
    isFuture = false,
  ): void => {
    if (a === b) return;
    const u = a < b ? a : b;
    const v = a < b ? b : a;
    const key = u * totalNodes + v;
    const existing = pairMap.get(key);
    if (!existing) {
      pairMap.set(key, {
        source: a,
        target: b,
        hasExplicitLink: explicit,
        hasEmbed: embed,
        mentionCount: explicit ? 1 : 0,
        isReciprocal: recip,
        cocitationScore: cocit,
        tagIdfCosine: tagCos,
        semanticCosine: 0,
        isFutureLink: isFuture,
      });
    } else {
      if (explicit) {
        existing.hasExplicitLink = true;
        existing.mentionCount++;
      }
      if (embed) existing.hasEmbed = true;
      if (recip) existing.isReciprocal = true;
      existing.cocitationScore = Math.min(1, existing.cocitationScore + cocit);
      existing.tagIdfCosine = Math.min(1, existing.tagIdfCosine + tagCos);
    }
  };

  for (let i = 0; i < realCount; i++) {
    const isPer = (nodeAuxFlags[i]! & AuxNodeFlag.PERIPHERAL) !== 0;
    const tp = topicOf[i]!;
    const members = topicMembers[tp]!;
    const hubs = topicHubs[tp]!;
    const degTarget = isPer
      ? rng() < 0.65
        ? 1
        : 0
      : (nodeFlags[i]! & NodeFlag.HUB) !== 0
        ? 6
        : 2 + (rng() < 0.45 ? 1 : 0);

    for (let d = 0; d < degTarget; d++) {
      let target: number;
      if (rng() < 0.80) {
        target =
          hubs.length > 0 && rng() < 0.55
            ? hubs[Math.floor(rng() * hubs.length)]!
            : members[Math.floor(rng() * members.length)]!;
      } else {
        const otherTp =
          rng() < 0.65
            ? (tp + 1 + Math.floor(rng() * 2)) % latentTopics
            : Math.floor(rng() * latentTopics);
        const otherMembers = topicMembers[otherTp]!;
        target = otherMembers[Math.floor(rng() * otherMembers.length)]!;
      }
      upsertPair(
        i,
        target,
        true,
        rng() < 0.18,
        rng() < 0.34,
        rng() < 0.3 ? 0.42 : 0,
        rng() < 0.5 ? 0.62 : 0,
      );
    }

    if (!isPer && rng() < 0.42) {
      const target = members[Math.floor(rng() * members.length)]!;
      upsertPair(i, target, false, false, false, 0.38 + rng() * 0.4, 0.48 + rng() * 0.4);
    }
  }

  for (let f = realCount; f < totalNodes; f++) {
    const tp = topicOf[f]!;
    const members = topicMembers[tp]!;
    const invokers = 1 + (rng() < 0.45 ? 1 : 0);
    for (let k = 0; k < invokers; k++) {
      const src = members[Math.floor(rng() * members.length)]!;
      upsertPair(src, f, false, false, false, 0, 0, true);
    }
  }

  const sparsified = sparsifyCompositeEdges(totalNodes, Array.from(pairMap.values()));
  const buffers = allocateSimulationBuffers(totalNodes, sparsified.length, 16);

  // Re-inicializar posiciones exactamente con la misma esfera determinista que `CHAOS`
  fillDeterministicSpherePositions(initialPos, nodeFlags, totalNodes, seed);
  buffers.nodePositions.set(initialPos);
  buffers.nodeFlags.set(nodeFlags);
  buffers.nodeAuxFlags.set(nodeAuxFlags);
  buffers.nodeInfoDensity.set(infoDensity);
  buffers.nodeRecency.set(recency);

  for (let i = 0; i < totalNodes; i++) {
    buffers.nodeClusterIds[i] = nodes[i]!.clusterId;
    buffers.nodeClassIds[i] = nodes[i]!.classIndex ?? 7;
  }

  const edges: GraphEdge[] = new Array(sparsified.length);
  for (let e = 0; e < sparsified.length; e++) {
    const item = sparsified[e]!;
    buffers.edgeSources[e] = item.source;
    buffers.edgeTargets[e] = item.target;
    buffers.edgeWeights[e] = item.weight;
    buffers.edgeKindFlags[e] = item.kindFlags;
    edges[e] = {
      index: e,
      sourceIndex: item.source,
      targetIndex: item.target,
      weight: item.weight,
      kindFlags: item.kindFlags,
    };
  }
  fillEdgeRelTypes(buffers, edges);

  const csrData = buildCsrAndMasses(
    totalNodes,
    buffers.edgeSources,
    buffers.edgeTargets,
    buffers.edgeWeights,
    buffers.edgeKindFlags,
    buffers.nodeFlags,
    buffers.nodeInfoDensity,
  );
  buffers.nodeMasses.set(csrData.masses);
  buffers.nodeRadii.set(csrData.radii);

  let maxDeg = 1;
  for (let i = 0; i < totalNodes; i++) {
    const deg = csrData.degrees[i]!;
    nodes[i]!.degree = deg;
    if (deg > maxDeg) maxDeg = deg;
  }
  for (let i = 0; i < totalNodes; i++) {
    buffers.nodeWeights[i] = csrData.degrees[i]! / maxDeg;
  }

  const palette = DEFAULT_THEME_CONFIG.defaultClusterPalette;
  const clusters: FieldCluster[] = TOPIC_NAMES.map((name, k) => {
    const hex = palette[k % palette.length] ?? '#38BDF8';
    const rgb = hexToRgbNormalized(hex);
    buffers.clusterColorsRgb[k * 3] = rgb[0];
    buffers.clusterColorsRgb[k * 3 + 1] = rgb[1];
    buffers.clusterColorsRgb[k * 3 + 2] = rgb[2];
    return {
      index: k,
      id: `topic:${k}`,
      label: name,
      sourceType: 'mixed',
      colorHex: hex,
      colorRgb: rgb,
      centroid: [0, 0, 0],
      attractorStrength: 0,
      radius: 30,
      memberCount: topicMembers[k]?.length ?? 0,
      enabled: true,
      roiSelected: false,
    };
  });

  const base: GraphDataset = {
    schemaVersion: 1,
    datasetId: `sandbox:organic:${totalNodes}:${seed}`,
    nodes,
    edges,
    clusters,
    buffers,
    csr: csrData.full,
    generatedAt: Date.now(),
  };
  return materializeClassicTagNodes(base, 0.65);
}

/** Materializa `#tags` como nodos visibles (modo classic) con peso IDF. */
export function materializeClassicTagNodes(base: GraphDataset, tagEdgeWeight = 0.65): GraphDataset {
  const baseN = base.buffers.nodeCount;
  const realCount = base.nodes.filter((n) => !n.isFuture).length;
  const tagMembers = new Map<string, number[]>();

  for (let i = 0; i < baseN; i++) {
    const node = base.nodes[i];
    if (!node || node.isFuture || !Array.isArray(node.tags)) continue;
    const seen = new Set<string>();
    for (const raw of node.tags) {
      const clean = String(raw ?? '').trim().replace(/^#/, '').toLowerCase();
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      const list = tagMembers.get(clean) ?? [];
      list.push(i);
      tagMembers.set(clean, list);
    }
  }

  const selected = Array.from(tagMembers.entries()).filter(([, members]) => members.length >= 2);
  if (selected.length === 0) return base;

  const rng = createDeterministicRng(902107 ^ baseN);
  const oldB = base.buffers;
  const tagCount = selected.length;
  const totalN = baseN + tagCount;
  const newNodes: GraphNode[] = base.nodes.map((n) => ({ ...n }));
  const extraEdges: GraphEdge[] = [];
  const tagPos = new Float32Array(tagCount * 3);
  const tagFlags = new Uint8Array(tagCount);
  const tagInfo = new Float32Array(tagCount);
  const tagRec = new Float32Array(tagCount);
  const logDenom = Math.log(Math.max(3, realCount + 1));
  const baseWeight = Math.max(0.05, Math.min(1, tagEdgeWeight));

  for (let k = 0; k < tagCount; k++) {
    const [tag, members] = selected[k]!;
    const idx = baseN + k;
    const idfRatio = Math.max(0.14, Math.min(1.0, Math.log((realCount + 1) / (members.length + 1)) / logDenom));
    const isSubTag = tag.startsWith('sub/');
    const isDomTag = tag.startsWith('dom/');
    const isUmbrella = /^(fmt|rev)\//.test(tag) || members.length > realCount * 0.14;
    const umbrellaScale = isSubTag ? 1.08 : isDomTag ? 0.36 : isUmbrella ? 0.10 : 0.78;
    const wEdge = Math.max(0.06, Math.min(0.92, baseWeight * idfRatio * umbrellaScale));

    let bx = 0;
    let by = 0;
    let bz = 0;
    for (const mi of members) {
      bx += oldB.nodePositions[mi * 3]!;
      by += oldB.nodePositions[mi * 3 + 1]!;
      bz += oldB.nodePositions[mi * 3 + 2]!;
      extraEdges.push({
        index: 0,
        sourceIndex: mi,
        targetIndex: idx,
        weight: wEdge,
        kindFlags: EdgeKindFlag.SHARED_TAG | EdgeKindFlag.EXPLICIT_LINK,
      });
    }
    const inv = 1 / Math.max(1, members.length);
    tagPos[k * 3] = bx * inv + (rng() - 0.5) * 8;
    tagPos[k * 3 + 1] = by * inv + (rng() - 0.5) * 8;
    tagPos[k * 3 + 2] = bz * inv + (rng() - 0.5) * 8;

    const isHubTag = members.length >= 16;
    if (isHubTag) tagFlags[k] = NodeFlag.HUB;
    tagInfo[k] = isUmbrella ? 0.18 : Math.min(0.88, 0.32 + Math.log1p(members.length) / 9);
    tagRec[k] = 0.72;

    newNodes.push({
      index: idx,
      id: `tag:${tag}`,
      label: `#${tag}`,
      clusterId: 0,
      ontologyClass: 'tag',
      domain: 'Tag',
      tags: [`#${tag}`],
      degree: members.length,
      isHub: isHubTag,
      recency: tagRec[k],
      infoDensity: tagInfo[k],
    });
  }

  const allEdges = [...base.edges, ...extraEdges].sort((a, b) => b.weight - a.weight);
  const totalE = allEdges.length;
  const buffers = allocateSimulationBuffers(totalN, totalE, Math.max(16, base.clusters.length));
  buffers.nodePositions.set(oldB.nodePositions, 0);
  buffers.nodePositions.set(tagPos, baseN * 3);
  buffers.nodeFlags.set(oldB.nodeFlags, 0);
  buffers.nodeFlags.set(tagFlags, baseN);
  buffers.nodeAuxFlags.set(oldB.nodeAuxFlags, 0);
  buffers.nodeClusterIds.set(oldB.nodeClusterIds, 0);
  buffers.nodeInfoDensity.set(oldB.nodeInfoDensity, 0);
  buffers.nodeInfoDensity.set(tagInfo, baseN);
  buffers.nodeRecency.set(oldB.nodeRecency, 0);
  buffers.nodeRecency.set(tagRec, baseN);
  buffers.clusterColorsRgb.set(
    oldB.clusterColorsRgb.subarray(0, Math.min(oldB.clusterColorsRgb.length, buffers.clusterColorsRgb.length)),
  );

  for (let e = 0; e < totalE; e++) {
    const edge = allEdges[e]!;
    edge.index = e;
    buffers.edgeSources[e] = edge.sourceIndex;
    buffers.edgeTargets[e] = edge.targetIndex;
    buffers.edgeWeights[e] = edge.weight;
    buffers.edgeKindFlags[e] = edge.kindFlags;
  }
  fillEdgeRelTypes(buffers, allEdges);

  const csrData = buildCsrAndMasses(
    totalN,
    buffers.edgeSources,
    buffers.edgeTargets,
    buffers.edgeWeights,
    buffers.edgeKindFlags,
    buffers.nodeFlags,
    buffers.nodeInfoDensity,
  );
  buffers.nodeMasses.set(csrData.masses);
  buffers.nodeRadii.set(csrData.radii);

  let maxDeg = 1;
  for (let i = 0; i < totalN; i++) {
    const d = csrData.degrees[i]!;
    newNodes[i]!.degree = d;
    if (d > maxDeg) maxDeg = d;
  }
  for (let i = 0; i < totalN; i++) {
    buffers.nodeWeights[i] = csrData.degrees[i]! / maxDeg;
  }

  return {
    schemaVersion: base.schemaVersion,
    datasetId: `${base.datasetId}:tags-classic`,
    nodes: newNodes,
    edges: allEdges,
    clusters: base.clusters.map((c) => ({ ...c })),
    buffers,
    csr: csrData.full,
    generatedAt: Date.now(),
  };
}

export interface IncrementalInjectionResult {
  dataset: GraphDataset;
  modifiedNodeIndices: Uint32Array;
  newNodeStartIndex: number;
}

/**
 * Inyecta `+addCount` notas nuevas en un dataset existente respetando posiciones previas
 * (inicialización en baricentro ponderado de vecinos existentes + flag `NEWLY_INJECTED`).
 */
export function injectIncrementalNotes(
  prev: GraphDataset,
  addCount = 50,
): IncrementalInjectionResult {
  const rng = createDeterministicRng((Date.now() & 0xffffffff) ^ prev.buffers.nodeCount);
  const oldB = prev.buffers;
  const oldN = oldB.nodeCount;
  const newN = oldN + addCount;

  // Índices de nodos reales existentes para conectar notas nuevas
  const realIndices: number[] = [];
  for (let i = 0; i < oldN; i++) {
    if (((oldB.nodeFlags[i] ?? 0) & NodeFlag.FUTURE) === 0) {
      realIndices.push(i);
    }
  }
  const safeReal = realIndices.length > 0 ? realIndices : [0];

  const addedEdges: GraphEdge[] = [];
  const modifiedSet = new Set<number>();
  const newNodes: GraphNode[] = prev.nodes.map((n) => ({ ...n }));

  const extraPos = new Float32Array(addCount * 3);
  const extraFlags = new Uint8Array(addCount);
  const extraAux = new Uint8Array(addCount);
  const extraCluster = new Uint32Array(addCount);
  const extraInfo = new Float32Array(addCount);
  const extraRec = new Float32Array(addCount);

  const clusterCount = Math.max(1, prev.clusters.length);

  for (let k = 0; k < addCount; k++) {
    const idx = oldN + k;
    modifiedSet.add(idx);
    extraAux[k] = AuxNodeFlag.NEWLY_INJECTED;
    extraInfo[k] = 0.30 + rng() * 0.55;
    extraRec[k] = 0.98;

    const role = rng();
    const links: Array<{ target: number; weight: number }> = [];

    if (role < 0.65) {
      const anchor = safeReal[Math.floor(rng() * safeReal.length)]!;
      links.push({ target: anchor, weight: 0.72 + rng() * 0.22 });
      if (prev.csr) {
        const s = prev.csr.offsets[anchor]!;
        const e = prev.csr.offsets[anchor + 1]!;
        if (e > s) {
          const nb = prev.csr.neighbors[s]!;
          if (((oldB.nodeFlags[nb] ?? 0) & NodeFlag.FUTURE) === 0) {
            links.push({ target: nb, weight: 0.56 + rng() * 0.24 });
          }
        }
      }
      extraCluster[k] = oldB.nodeClusterIds[anchor]!;
    } else if (role < 0.88) {
      const a = safeReal[Math.floor(rng() * safeReal.length)]!;
      const b = safeReal[Math.floor(rng() * safeReal.length)]!;
      links.push({ target: a, weight: 0.64 }, { target: b, weight: 0.60 });
      extraFlags[k] = NodeFlag.BRIDGE;
      extraCluster[k] = oldB.nodeClusterIds[a]!;
    } else {
      extraAux[k] = extraAux[k]! | AuxNodeFlag.PERIPHERAL;
      extraCluster[k] = Math.floor(rng() * clusterCount);
    }

    if (links.length > 0) {
      let bx = 0;
      let by = 0;
      let bz = 0;
      let wSum = 0;
      for (let j = 0; j < links.length; j++) {
        const lk = links[j]!;
        bx += oldB.nodePositions[lk.target * 3]! * lk.weight;
        by += oldB.nodePositions[lk.target * 3 + 1]! * lk.weight;
        bz += oldB.nodePositions[lk.target * 3 + 2]! * lk.weight;
        wSum += lk.weight;
        modifiedSet.add(lk.target);
        addedEdges.push({
          index: 0,
          sourceIndex: idx,
          targetIndex: lk.target,
          weight: lk.weight,
          kindFlags: EdgeKindFlag.EXPLICIT_LINK,
        });
      }
      extraPos[k * 3] = bx / wSum + (rng() - 0.5) * 3.0;
      extraPos[k * 3 + 1] = by / wSum + (rng() - 0.5) * 3.0;
      extraPos[k * 3 + 2] = bz / wSum + (rng() - 0.5) * 3.0;
    } else {
      const cid = extraCluster[k]!;
      const cx = oldB.clusterCentroids[cid * 3] ?? 0;
      const cy = oldB.clusterCentroids[cid * 3 + 1] ?? 0;
      const cz = oldB.clusterCentroids[cid * 3 + 2] ?? 0;
      extraPos[k * 3] = cx + (rng() - 0.5) * 55;
      extraPos[k * 3 + 1] = cy + (rng() - 0.5) * 55;
      extraPos[k * 3 + 2] = cz + (rng() - 0.5) * 55;
    }

    newNodes.push({
      index: idx,
      id: `note:inc:${idx + 1}`,
      label: `Nueva Nota #${idx + 1}`,
      clusterId: extraCluster[k]!,
      domain: prev.clusters[extraCluster[k]!]?.label ?? 'Emergente',
      tags: ['#nueva'],
      degree: links.length,
      isBridge: (extraFlags[k]! & NodeFlag.BRIDGE) !== 0,
      recency: extraRec[k],
      infoDensity: extraInfo[k],
      ontologyClass: 'concept',
      classIndex: 1,
    });
  }

  const allEdges = [...prev.edges, ...addedEdges].sort((a, b) => b.weight - a.weight);
  const newE = allEdges.length;
  const buffers = allocateSimulationBuffers(newN, newE, Math.max(16, prev.clusters.length));

  buffers.nodePositions.set(oldB.nodePositions, 0);
  buffers.nodePositions.set(extraPos, oldN * 3);

  buffers.nodeFlags.set(oldB.nodeFlags, 0);
  buffers.nodeFlags.set(extraFlags, oldN);

  for (let i = 0; i < oldN; i++) {
    buffers.nodeAuxFlags[i] = oldB.nodeAuxFlags[i]! & ~AuxNodeFlag.NEWLY_INJECTED;
  }
  buffers.nodeAuxFlags.set(extraAux, oldN);

  buffers.nodeClusterIds.set(oldB.nodeClusterIds, 0);
  buffers.nodeClusterIds.set(extraCluster, oldN);
  if (oldB.nodeClassIds) buffers.nodeClassIds.set(oldB.nodeClassIds, 0);
  for (let i = oldN; i < newN; i++) buffers.nodeClassIds[i] = 1;

  buffers.nodeClusterL0.set(oldB.nodeClusterL0, 0);
  buffers.nodeInfoDensity.set(oldB.nodeInfoDensity, 0);
  buffers.nodeInfoDensity.set(extraInfo, oldN);

  buffers.nodeRecency.set(oldB.nodeRecency, 0);
  buffers.nodeRecency.set(extraRec, oldN);

  buffers.clusterCentroids.set(
    oldB.clusterCentroids.subarray(0, Math.min(oldB.clusterCentroids.length, buffers.clusterCentroids.length)),
  );
  buffers.clusterColorsRgb.set(
    oldB.clusterColorsRgb.subarray(0, Math.min(oldB.clusterColorsRgb.length, buffers.clusterColorsRgb.length)),
  );

  for (let e = 0; e < newE; e++) {
    const edge = allEdges[e]!;
    edge.index = e;
    buffers.edgeSources[e] = edge.sourceIndex;
    buffers.edgeTargets[e] = edge.targetIndex;
    buffers.edgeWeights[e] = edge.weight;
    buffers.edgeKindFlags[e] = edge.kindFlags;
  }
  fillEdgeRelTypes(buffers, allEdges);

  const csrData = buildCsrAndMasses(
    newN,
    buffers.edgeSources,
    buffers.edgeTargets,
    buffers.edgeWeights,
    buffers.edgeKindFlags,
    buffers.nodeFlags,
    buffers.nodeInfoDensity,
  );
  buffers.nodeMasses.set(csrData.masses);
  buffers.nodeRadii.set(csrData.radii);

  let maxDeg = 1;
  for (let i = 0; i < newN; i++) {
    newNodes[i]!.degree = csrData.degrees[i]!;
    if (csrData.degrees[i]! > maxDeg) maxDeg = csrData.degrees[i]!;
  }
  for (let i = 0; i < newN; i++) {
    buffers.nodeWeights[i] = csrData.degrees[i]! / maxDeg;
  }

  return {
    dataset: {
      schemaVersion: prev.schemaVersion,
      datasetId: prev.datasetId,
      nodes: newNodes,
      edges: allEdges,
      clusters: prev.clusters.map((c) => ({ ...c })),
      buffers,
      csr: csrData.full,
      generatedAt: Date.now(),
    },
    modifiedNodeIndices: Uint32Array.from(modifiedSet),
    newNodeStartIndex: oldN,
  };
}

interface RawJsonNode {
  id?: string | number;
  label?: string;
  title?: string;
  name?: string;
  domain?: string;
  folder?: string;
  tags?: string[];
  recency?: number;
  infoDensity?: number;
  isFuture?: boolean;
  unresolved?: boolean;
  x?: number;
  y?: number;
  z?: number;
}

interface RawJsonEdge {
  source?: string | number;
  target?: string | number;
  from?: string | number;
  to?: string | number;
  weight?: number;
  bidirectional?: boolean;
  embed?: boolean;
  predicate?: string;
  type?: string;
}

interface RawJsonGraph {
  nodes?: RawJsonNode[];
  edges?: RawJsonEdge[];
  links?: RawJsonEdge[];
}

/**
 * Importa un archivo `.json` arrastrado (Drag & Drop) con formato `{ nodes, edges | links }`
 * hacia un `GraphDataset` listo para el motor topológico v5.
 */
export function parseJsonGraphDataset(rawText: string, fileName: string): GraphDataset {
  const parsed = JSON.parse(rawText) as RawJsonGraph;
  if (!parsed || !Array.isArray(parsed.nodes) || parsed.nodes.length === 0) {
    throw new Error('El JSON debe contener un arreglo no vacío "nodes".');
  }

  const rawEdges = Array.isArray(parsed.edges)
    ? parsed.edges
    : Array.isArray(parsed.links)
      ? parsed.links
      : [];

  const N = parsed.nodes.length;
  const idToIndex = new Map<string, number>();
  const nodes: GraphNode[] = [];
  const nodeFlags = new Uint8Array(N);
  const nodeAuxFlags = new Uint8Array(N);
  const infoDensity = new Float32Array(N);
  const recency = new Float32Array(N);
  const positions = new Float32Array(N * 3);
  const hasExplicitPos = new Uint8Array(N);

  for (let i = 0; i < N; i++) {
    const rn = parsed.nodes[i]!;
    const id = String(rn.id ?? `n-${i}`);
    idToIndex.set(id, i);
    const label = String(rn.label ?? rn.title ?? rn.name ?? id);
    const isFut = Boolean(rn.isFuture || rn.unresolved);
    if (isFut) nodeFlags[i] = NodeFlag.FUTURE;

    infoDensity[i] = typeof rn.infoDensity === 'number' ? Math.max(0, Math.min(1, rn.infoDensity)) : 0.35;
    recency[i] = typeof rn.recency === 'number' ? Math.max(0, Math.min(1, rn.recency)) : 0.5;

    if (typeof rn.x === 'number' && typeof rn.y === 'number' && typeof rn.z === 'number') {
      positions[i * 3] = rn.x;
      positions[i * 3 + 1] = rn.y;
      positions[i * 3 + 2] = rn.z;
      hasExplicitPos[i] = 1;
    }

    nodes.push({
      index: i,
      id,
      label,
      clusterId: isFut ? 15 : 0,
      domain: rn.domain ?? rn.folder,
      tags: Array.isArray(rn.tags) ? rn.tags : undefined,
      degree: 0,
      isFuture: isFut,
      recency: recency[i],
      infoDensity: infoDensity[i],
      ontologyClass: typeof (rn as { class?: string }).class === 'string' ? (rn as { class?: string }).class : undefined,
      classIndex: classIndexOf((rn as { class?: string }).class),
    });
  }

  const sphereFallback = new Float32Array(N * 3);
  fillDeterministicSpherePositions(sphereFallback, nodeFlags, N, DEFAULT_SIM_SEED);
  for (let i = 0; i < N; i++) {
    if (hasExplicitPos[i] === 0) {
      positions[i * 3] = sphereFallback[i * 3]!;
      positions[i * 3 + 1] = sphereFallback[i * 3 + 1]!;
      positions[i * 3 + 2] = sphereFallback[i * 3 + 2]!;
    }
  }

  const edges: GraphEdge[] = [];
  for (let i = 0; i < rawEdges.length; i++) {
    const re = rawEdges[i]!;
    const sKey = re.source ?? re.from;
    const tKey = re.target ?? re.to;
    if (sKey === undefined || tKey === undefined) continue;
    const s = idToIndex.get(String(sKey));
    const t = idToIndex.get(String(tKey));
    if (s === undefined || t === undefined || s === t) continue;

    const isFut = ((nodeFlags[s]! | nodeFlags[t]!) & NodeFlag.FUTURE) !== 0;
    let kindFlags: number = isFut ? EdgeKindFlag.FUTURE_LINK : EdgeKindFlag.EXPLICIT_LINK;
    if (re.bidirectional) kindFlags |= EdgeKindFlag.BIDIRECTIONAL;
    if (re.embed) kindFlags |= EdgeKindFlag.EMBED;

    const weight =
      typeof re.weight === 'number' ? Math.max(0.05, Math.min(1, re.weight)) : isFut ? 0.22 : 0.68;

    const predicate = typeof re.predicate === 'string' ? re.predicate : typeof re.type === 'string' ? re.type : undefined;
    edges.push({
      index: edges.length,
      sourceIndex: s,
      targetIndex: t,
      weight,
      kindFlags: predicate ? kindFlags | EdgeKindFlag.TYPED_PREDICATE : kindFlags,
      predicate,
    });
  }

  edges.sort((a, b) => b.weight - a.weight);
  const buffers = allocateSimulationBuffers(N, edges.length, 16);
  buffers.nodePositions.set(positions);
  buffers.nodeFlags.set(nodeFlags);
  buffers.nodeAuxFlags.set(nodeAuxFlags);
  buffers.nodeInfoDensity.set(infoDensity);
  buffers.nodeRecency.set(recency);
  for (let i = 0; i < N; i++) {
    buffers.nodeClassIds[i] = nodes[i]!.classIndex ?? 7;
  }

  for (let e = 0; e < edges.length; e++) {
    const edge = edges[e]!;
    edge.index = e;
    buffers.edgeSources[e] = edge.sourceIndex;
    buffers.edgeTargets[e] = edge.targetIndex;
    buffers.edgeWeights[e] = edge.weight;
    buffers.edgeKindFlags[e] = edge.kindFlags;
  }
  fillEdgeRelTypes(buffers, edges);

  const csrData = buildCsrAndMasses(
    N,
    buffers.edgeSources,
    buffers.edgeTargets,
    buffers.edgeWeights,
    buffers.edgeKindFlags,
    buffers.nodeFlags,
    buffers.nodeInfoDensity,
  );
  buffers.nodeMasses.set(csrData.masses);
  buffers.nodeRadii.set(csrData.radii);

  // Marcar Top-2% por grado como hubs y grado <= 1 como periferia
  const sortedByDeg = Array.from({ length: N }, (_, i) => i).sort(
    (a, b) => csrData.degrees[b]! - csrData.degrees[a]!,
  );
  const hubQuota = Math.max(1, Math.floor(N * 0.02));
  let maxDeg = 1;
  for (let i = 0; i < N; i++) {
    const d = csrData.degrees[i]!;
    nodes[i]!.degree = d;
    if (d > maxDeg) maxDeg = d;
    if (d <= 1 && (buffers.nodeFlags[i]! & NodeFlag.FUTURE) === 0) {
      buffers.nodeAuxFlags[i] = buffers.nodeAuxFlags[i]! | AuxNodeFlag.PERIPHERAL;
    }
  }
  for (let k = 0; k < hubQuota; k++) {
    const idx = sortedByDeg[k]!;
    if ((buffers.nodeFlags[idx]! & NodeFlag.FUTURE) === 0 && csrData.degrees[idx]! >= 3) {
      buffers.nodeFlags[idx] = buffers.nodeFlags[idx]! | NodeFlag.HUB;
      nodes[idx]!.isHub = true;
    }
  }
  for (let i = 0; i < N; i++) {
    buffers.nodeWeights[i] = csrData.degrees[i]! / maxDeg;
  }

  const colorHex = DEFAULT_THEME_CONFIG.defaultClusterPalette[0] ?? '#38BDF8';
  const colorRgb = hexToRgbNormalized(colorHex);
  buffers.clusterColorsRgb[0] = colorRgb[0];
  buffers.clusterColorsRgb[1] = colorRgb[1];
  buffers.clusterColorsRgb[2] = colorRgb[2];

  return {
    schemaVersion: 1,
    datasetId: `json:${fileName}:${Date.now()}`,
    nodes,
    edges,
    clusters: [
      {
        index: 0,
        id: 'leiden:0',
        label: 'Campo L1',
        sourceType: 'leiden',
        colorHex,
        colorRgb,
        centroid: [0, 0, 0],
        attractorStrength: 0,
        radius: 30,
        memberCount: N,
        enabled: true,
        roiSelected: false,
      },
    ],
    buffers,
    csr: csrData.full,
    generatedAt: Date.now(),
  };
}

function inferSandboxClass(label: string, isHub: boolean): string {
  if (isHub || label.startsWith('MOC')) return 'moc';
  if (label.startsWith('Concepto') || label.startsWith('Patrón')) return 'concept';
  if (label.startsWith('Modelo')) return 'entity';
  if (label.startsWith('Guía')) return 'project';
  if (label.startsWith('Síntesis') || label.startsWith('Tesis')) return 'synthesis';
  if (label.startsWith('Semilla')) return 'escrito';
  return 'source';
}
