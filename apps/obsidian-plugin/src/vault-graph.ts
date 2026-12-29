import {
  AuxNodeFlag,
  DEFAULT_THEME_CONFIG,
  EdgeKindFlag,
  EdgeRelationType,
  NodeFlag,
  allocateSimulationBuffers,
  buildCsrAndMasses,
  createDeterministicRng,
  hexToRgbNormalized,
  sparsifyCompositeEdges,
  type EdgeRelationTypeValue,
  type FieldCluster,
  type GraphDataset,
  type GraphEdge,
  type GraphNode,
  type NoteClassType,
  type RawPairSignal,
  type TagNodeMode,
} from '@core-graph';
import type { App, CachedMetadata } from 'obsidian';

const SCHEMA_VERSION = 1;

export interface VaultGraphBuildOptions {
  hideSources?: boolean;
  tagNodeMode?: TagNodeMode;
  tagEdgeWeight?: number;
}

function inferVaultNoteClass(filePath: string, cache: CachedMetadata | null): NoteClassType {
  const fmClass = typeof cache?.frontmatter?.class === 'string' ? cache.frontmatter.class.toLowerCase() : '';
  switch (fmClass) {
    case 'moc':
    case 'concept':
    case 'entity':
    case 'project':
    case 'synthesis':
    case 'personal_note':
    case 'source_chat':
      return fmClass;
  }
  const top = filePath.split('/')[0] ?? '';
  if (top === '10_MOCs') return 'moc';
  if (top === '20_Conceptos') return 'concept';
  if (top === '30_Entidades') return 'entity';
  if (top === '40_Proyectos') return 'project';
  if (top === '50_Sintesis') return 'synthesis';
  if (top === '60_Escritos') return 'personal_note';
  if (top === '90_Fuentes') return 'source_chat';
  return 'other';
}

const FM_PREDICATE_MAP: ReadonlyArray<{ key: string; rel: EdgeRelationTypeValue }> = [
  { key: 'contradicts', rel: EdgeRelationType.CONTRADICTS },
  { key: 'continues', rel: EdgeRelationType.CONTINUES },
  { key: 'sources', rel: EdgeRelationType.SOURCES },
  { key: 'project', rel: EdgeRelationType.PROJECT },
  { key: 'concepts', rel: EdgeRelationType.CONCEPTS },
  { key: 'entities', rel: EdgeRelationType.ENTITIES },
  { key: 'parent', rel: EdgeRelationType.PARENT },
  { key: 'related', rel: EdgeRelationType.RELATED },
];

/**
 * Construye el `GraphDataset` completo desde `Vault` y `MetadataCache` de Obsidian:
 * - Excluye automáticamente `00_Meta/` y `_pipeline/` del grafo conceptual
 * - Opcionalmente excluye `90_Fuentes/` (higiene móvil iOS / vista de conocimiento destilado)
 * - Usa `created`/`updated` de frontmatter YAML (fallback a `stat.mtime`) para Recencia
 * - Enlaces explícitos (`resolvedLinks`), embeds (`cache.embeds`), frecuencia de mención y bidireccionalidad
 * - Similitud TF-IDF de tags (filtrando tags masivos > 15% de la bóveda para evitar cliques O(N²))
 * - Conceptos Futuros `[[?]]` desde `unresolvedLinks` marcados con `NodeFlag.FUTURE` (física asimétrica)
 */
export function buildVaultGraphDataset(
  app: App,
  options: VaultGraphBuildOptions = {},
): GraphDataset {
  const hideSources = Boolean(options.hideSources);
  const tagNodeMode: TagNodeMode = options.tagNodeMode ?? 'classic';
  const tagEdgeWeight = Math.max(0.05, Math.min(1, options.tagEdgeWeight ?? 0.90));
  const allFiles = app.vault.getMarkdownFiles();
  const files = allFiles.filter((f) => {
    const p = f.path;
    if (p.startsWith('00_Meta/') || p.startsWith('_pipeline/')) return false;
    if (hideSources && p.startsWith('90_Fuentes/')) return false;
    return true;
  });
  const datasetId = `vault:${app.vault.getName()}${hideSources ? ':distilled' : ''}:tags-${tagNodeMode}`;

  if (files.length === 0) {
    return buildEmptyVaultPlaceholder(datasetId);
  }

  const rng = createDeterministicRng(202650);
  const pathToIndex = new Map<string, number>();
  const nodes: GraphNode[] = [];
  const rawRecencyValues: number[] = [];
  const rawSizeValues: number[] = [];
  const fileTags: string[][] = [];
  const tagDocFreq = new Map<string, number>();

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    if (!file) continue;

    const idx = nodes.length;
    pathToIndex.set(file.path, idx);

    const topFolder = file.path.includes('/') ? (file.path.split('/')[0] ?? 'Raíz') : 'Raíz';
    const cache = app.metadataCache.getFileCache(file);
    const tags = extractNormalizedTags(cache);
    fileTags.push(tags);

    for (let t = 0; t < tags.length; t++) {
      const tag = tags[t]!;
      tagDocFreq.set(tag, (tagDocFreq.get(tag) ?? 0) + 1);
    }

    const headingsCount = cache?.headings?.length ?? 0;
    const fmWords = Number(cache?.frontmatter?.word_count ?? 0);
    const sizeScore =
      fmWords > 0
        ? Math.log1p(fmWords * 6) + headingsCount * 0.45
        : Math.log1p(Math.max(0, file.stat.size)) + headingsCount * 0.45;
    rawSizeValues.push(sizeScore);
    rawRecencyValues.push(extractYamlTimestampMs(cache, file.stat.mtime));

    const fmDomain = typeof cache?.frontmatter?.domain === 'string' ? cache.frontmatter.domain : topFolder;
    const noteClass = inferVaultNoteClass(file.path, cache);

    nodes.push({
      index: idx,
      id: file.path,
      label: file.basename,
      clusterId: 0,
      noteClass,
      hostRef: file.path,
      domain: fmDomain,
      tags,
      degree: 0,
    });
  }

  const realCount = nodes.length;

  // Normalizar recencia y densidad informacional en [0, 1]
  let minMtime = Infinity;
  let maxMtime = -Infinity;
  let maxSize = 1;
  for (let i = 0; i < realCount; i++) {
    const mt = rawRecencyValues[i]!;
    if (mt < minMtime) minMtime = mt;
    if (mt > maxMtime) maxMtime = mt;
    if (rawSizeValues[i]! > maxSize) maxSize = rawSizeValues[i]!;
  }
  const mtimeSpan = Math.max(1, maxMtime - minMtime);

  // Recolectar conceptos futuros [[?]] desde unresolvedLinks (acotado a los más citados si hay miles)
  const unresolvedLinks = app.metadataCache.unresolvedLinks;
  const futureInvokers = new Map<string, number[]>();
  for (const [sourcePath, targets] of Object.entries(unresolvedLinks)) {
    const srcIdx = pathToIndex.get(sourcePath);
    if (srcIdx === undefined) continue;
    for (const targetName of Object.keys(targets)) {
      const cleanName = targetName.trim();
      if (!cleanName) continue;
      let list = futureInvokers.get(cleanName);
      if (!list) {
        list = [];
        futureInvokers.set(cleanName, list);
      }
      list.push(srcIdx);
    }
  }

  const maxFutures = Math.min(450, Math.max(40, Math.round(realCount * 0.12)));
  const futureEntries = Array.from(futureInvokers.entries())
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, maxFutures);

  for (let f = 0; f < futureEntries.length; f++) {
    const [futureName] = futureEntries[f]!;
    const idx = nodes.length;
    nodes.push({
      index: idx,
      id: `future:${futureName}`,
      label: `[[${futureName}]]`,
      clusterId: 15,
      noteClass: 'future_concept',
      hostRef: futureName,
      domain: 'Futuros [[?]]',
      degree: 0,
      isFuture: true,
      recency: 0.92,
      infoDensity: 0.08,
    });
  }

  // Materializar nodos `#tag` (estilo Obsidian clásico o selectivo) si está activo
  const tagNodeIndices = new Map<string, { idx: number; members: number[] }>();
  if (tagNodeMode !== 'off') {
    const membersByTag = new Map<string, number[]>();
    for (let i = 0; i < realCount; i++) {
      const tags = fileTags[i]!;
      for (let t = 0; t < tags.length; t++) {
        const tag = tags[t]!;
        let list = membersByTag.get(tag);
        if (!list) {
          list = [];
          membersByTag.set(tag, list);
        }
        list.push(i);
      }
    }
    const maxSelective = Math.max(12, Math.floor(realCount * 0.12));
    membersByTag.forEach((members, tag) => {
      if (tagNodeMode === 'selective') {
        const isUmbrella = /^(dom|fmt|rev)\//.test(tag);
        if (members.length < 2 || members.length > maxSelective || isUmbrella) return;
      }
      const idx = nodes.length;
      tagNodeIndices.set(tag, { idx, members });
      nodes.push({
        index: idx,
        id: `tag:${tag}`,
        label: `#${tag}`,
        clusterId: 0,
        noteClass: 'tag',
        domain: 'Tag',
        tags: [tag],
        degree: members.length,
        isHub: members.length >= 12,
        recency: 0.72,
        infoDensity: Math.min(1, 0.25 + Math.log1p(members.length) / 8),
      });
    });
  }

  const totalNodes = nodes.length;

  // Mapear relaciones tipadas declaradas en frontmatter YAML (`continues`, `contradicts`, `concepts`, etc.)
  const pairRelationMap = new Map<number, EdgeRelationTypeValue>();
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    if (!file) continue;
    const srcIdx = pathToIndex.get(file.path);
    if (srcIdx === undefined) continue;
    const fm = app.metadataCache.getFileCache(file)?.frontmatter;
    if (!fm) continue;
    for (let p = 0; p < FM_PREDICATE_MAP.length; p++) {
      const { key, rel } = FM_PREDICATE_MAP[p]!;
      const rawVal = fm[key];
      const list = Array.isArray(rawVal) ? rawVal : typeof rawVal === 'string' ? [rawVal] : [];
      for (let k = 0; k < list.length; k++) {
        const m = String(list[k] ?? '').match(/^\[\[([^\]|#]+)/);
        if (!m) continue;
        const targetFile = app.metadataCache.getFirstLinkpathDest(m[1]!.trim(), file.path);
        if (!targetFile) continue;
        const dstIdx = pathToIndex.get(targetFile.path);
        if (dstIdx === undefined || dstIdx === srcIdx) continue;
        const u = srcIdx < dstIdx ? srcIdx : dstIdx;
        const v = srcIdx < dstIdx ? dstIdx : srcIdx;
        const pKey = u * totalNodes + v;
        if (!pairRelationMap.has(pKey)) {
          pairRelationMap.set(pKey, rel);
        }
      }
    }
  }

  // Recolectar embeds explícitos por archivo fuente
  const embedPairSet = new Set<number>();
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    if (!file) continue;
    const srcIdx = pathToIndex.get(file.path);
    if (srcIdx === undefined) continue;
    const cache = app.metadataCache.getFileCache(file);
    const embeds = cache?.embeds;
    if (!embeds) continue;
    for (let k = 0; k < embeds.length; k++) {
      const targetFile = app.metadataCache.getFirstLinkpathDest(embeds[k]!.link, file.path);
      if (!targetFile) continue;
      const dstIdx = pathToIndex.get(targetFile.path);
      if (dstIdx !== undefined && dstIdx !== srcIdx) {
        const u = srcIdx < dstIdx ? srcIdx : dstIdx;
        const v = srcIdx < dstIdx ? dstIdx : srcIdx;
        embedPairSet.add(u * totalNodes + v);
      }
    }
  }

  // Enlaces explícitos desde resolvedLinks (con frecuencia y reciprocidad)
  const resolvedLinks = app.metadataCache.resolvedLinks;
  const pairMap = new Map<number, RawPairSignal>();
  const directedExists = new Set<number>();

  for (const [sourcePath, targets] of Object.entries(resolvedLinks)) {
    const srcIdx = pathToIndex.get(sourcePath);
    if (srcIdx === undefined) continue;
    for (const [targetPath, count] of Object.entries(targets)) {
      const dstIdx = pathToIndex.get(targetPath);
      if (dstIdx === undefined || dstIdx === srcIdx) continue;
      directedExists.add(srcIdx * totalNodes + dstIdx);

      const u = srcIdx < dstIdx ? srcIdx : dstIdx;
      const v = srcIdx < dstIdx ? dstIdx : srcIdx;
      const key = u * totalNodes + v;
      const existing = pairMap.get(key);
      if (!existing) {
        pairMap.set(key, {
          source: srcIdx,
          target: dstIdx,
          hasExplicitLink: true,
          hasEmbed: embedPairSet.has(key),
          mentionCount: Math.max(1, count),
          isReciprocal: false,
          cocitationScore: 0,
          tagIdfCosine: 0,
          semanticCosine: 0,
        });
      } else {
        existing.mentionCount += Math.max(1, count);
        if (directedExists.has(dstIdx * totalNodes + srcIdx)) {
          existing.isReciprocal = true;
        }
      }
    }
  }

  // Verificar reciprocidad en pares ya creados
  pairMap.forEach((sig) => {
    if (
      directedExists.has(sig.source * totalNodes + sig.target) &&
      directedExists.has(sig.target * totalNodes + sig.source)
    ) {
      sig.isReciprocal = true;
    }
  });

  // Similitud TF-IDF de tags específicos (ignora tags en 1 sola nota o en > 15% de la bóveda / > 60 notas)
  const tagPostings = new Map<string, number[]>();
  const maxTagBucket = Math.min(60, Math.max(12, Math.floor(realCount * 0.15)));
  const idfByTag = new Map<string, number>();

  tagDocFreq.forEach((df, tag) => {
    if (df >= 2 && df <= maxTagBucket) {
      idfByTag.set(tag, Math.log((realCount + 1) / (df + 1)));
      tagPostings.set(tag, []);
    }
  });

  const nodeIdfNorm = new Float32Array(realCount);
  for (let i = 0; i < realCount; i++) {
    const tags = fileTags[i]!;
    let sumSq = 0;
    for (let t = 0; t < tags.length; t++) {
      const tag = tags[t]!;
      const idf = idfByTag.get(tag);
      if (idf === undefined) continue;
      sumSq += idf * idf;
      tagPostings.get(tag)?.push(i);
    }
    nodeIdfNorm[i] = Math.sqrt(sumSq);
  }

  const tagDotMap = new Map<number, number>();
  tagPostings.forEach((posting, tag) => {
    const idf = idfByTag.get(tag) ?? 0;
    const idf2 = idf * idf;
    for (let a = 0; a < posting.length; a++) {
      const u = posting[a]!;
      for (let b = a + 1; b < posting.length; b++) {
        const v = posting[b]!;
        const key = u * totalNodes + v;
        tagDotMap.set(key, (tagDotMap.get(key) ?? 0) + idf2);
      }
    }
  });

  tagDotMap.forEach((dot, key) => {
    const u = Math.floor(key / totalNodes);
    const v = key % totalNodes;
    const denom = nodeIdfNorm[u]! * nodeIdfNorm[v]!;
    if (denom <= 0) return;
    const cos = Math.min(1, dot / denom);
    if (cos < 0.25) return;

    const existing = pairMap.get(key);
    if (existing) {
      existing.tagIdfCosine = cos;
    } else {
      pairMap.set(key, {
        source: u,
        target: v,
        hasExplicitLink: false,
        hasEmbed: false,
        mentionCount: 0,
        isReciprocal: false,
        cocitationScore: 0,
        tagIdfCosine: cos,
        semanticCosine: 0,
      });
    }
  });

  // Agregar enlaces asimétricos hacia conceptos futuros [[?]]
  for (let f = 0; f < futureEntries.length; f++) {
    const futIdx = realCount + f;
    const invokers = futureEntries[f]![1];
    for (let k = 0; k < invokers.length; k++) {
      const srcIdx = invokers[k]!;
      pairMap.set(srcIdx * totalNodes + futIdx, {
        source: srcIdx,
        target: futIdx,
        hasExplicitLink: false,
        hasEmbed: false,
        mentionCount: 1,
        isReciprocal: false,
        cocitationScore: 0,
        tagIdfCosine: 0,
        semanticCosine: 0,
        isFutureLink: true,
      });
    }
  }

  const sparsified = sparsifyCompositeEdges(totalNodes, Array.from(pairMap.values()));

  // Añadir aristas explícitas nota -> esfera #tag con peso adaptativo IDF (sub/* precisos = meso-núcleos; fmt/rev paraguas = suaves)
  const tagEdges: Array<{ source: number; target: number; weight: number; kindFlags: number }> = [];
  const logDenom = Math.log(Math.max(3, realCount + 1));
  tagNodeIndices.forEach(({ idx: tagIdx, members }, tag) => {
    const idfRatio = Math.max(0.14, Math.min(1.0, Math.log((realCount + 1) / (members.length + 1)) / logDenom));
    const isSubTag = tag.startsWith('sub/');
    const isDomTag = tag.startsWith('dom/');
    const isUmbrella = /^(fmt|rev)\//.test(tag) || members.length > realCount * 0.14;
    const umbrellaScale = isSubTag ? 1.08 : isDomTag ? 0.36 : isUmbrella ? 0.10 : 0.78;
    const wTag = Math.max(0.06, Math.min(0.92, tagEdgeWeight * idfRatio * umbrellaScale));
    for (let m = 0; m < members.length; m++) {
      tagEdges.push({
        source: members[m]!,
        target: tagIdx,
        weight: wTag,
        kindFlags: EdgeKindFlag.SHARED_TAG | EdgeKindFlag.EXPLICIT_LINK,
      });
    }
  });

  const combinedEdges = [...sparsified, ...tagEdges].sort((a, b) => b.weight - a.weight);
  const buffers = allocateSimulationBuffers(totalNodes, combinedEdges.length, 16);

  // Nube inicial caótica determinista (sin hemisferios artificiales)
  for (let i = 0; i < totalNodes; i++) {
    const node = nodes[i]!;
    const isFut = Boolean(node.isFuture);
    const isTag = node.noteClass === 'tag';
    const u = rng() * 2 - 1;
    const th = rng() * Math.PI * 2;
    const rp = Math.sqrt(Math.max(0, 1 - u * u));
    const r = isFut ? 165 + rng() * 35 : 105 * Math.cbrt(rng());
    buffers.nodePositions[i * 3] = Math.cos(th) * rp * r;
    buffers.nodePositions[i * 3 + 1] = u * r;
    buffers.nodePositions[i * 3 + 2] = Math.sin(th) * rp * r;

    if (isFut) {
      buffers.nodeFlags[i] = NodeFlag.FUTURE;
      buffers.nodeClusterIds[i] = 15;
      buffers.nodeRecency[i] = 0.92;
      buffers.nodeInfoDensity[i] = 0.08;
    } else if (isTag) {
      if (node.isHub) buffers.nodeFlags[i] = NodeFlag.HUB;
      buffers.nodeRecency[i] = node.recency ?? 0.72;
      buffers.nodeInfoDensity[i] = node.infoDensity ?? 0.45;
    } else {
      const rec = (rawRecencyValues[i]! - minMtime) / mtimeSpan;
      const dens = Math.min(1, rawSizeValues[i]! / maxSize);
      buffers.nodeRecency[i] = rec;
      buffers.nodeInfoDensity[i] = dens;
      node.recency = rec;
      node.infoDensity = dens;
    }
  }

  const edges: GraphEdge[] = new Array(combinedEdges.length);
  for (let e = 0; e < combinedEdges.length; e++) {
    const item = combinedEdges[e]!;
    const sNode = nodes[item.source];
    const tNode = nodes[item.target];
    const u = item.source < item.target ? item.source : item.target;
    const v = item.source < item.target ? item.target : item.source;
    const relType: EdgeRelationTypeValue =
      sNode?.noteClass === 'tag' || tNode?.noteClass === 'tag'
        ? EdgeRelationType.TAG
        : pairRelationMap.get(u * totalNodes + v) ?? EdgeRelationType.GENERAL;

    buffers.edgeSources[e] = item.source;
    buffers.edgeTargets[e] = item.target;
    buffers.edgeWeights[e] = item.weight;
    buffers.edgeKindFlags[e] = item.kindFlags;
    buffers.edgeRelationType[e] = relType;
    edges[e] = {
      index: e,
      sourceIndex: item.source,
      targetIndex: item.target,
      weight: item.weight,
      kindFlags: item.kindFlags,
      relationType: relType,
    };
  }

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

  // Promoción ontológica multi-escala de centros reales (MOCs, Proyectos, Conceptos, Entidades, Síntesis, #sub/* específicos) + respaldo Top-2.5%
  const umbrellaLimit = Math.max(24, Math.floor(realCount * 0.14));
  let maxDeg = 1;
  for (let i = 0; i < totalNodes; i++) {
    const d = csrData.degrees[i]!;
    const node = nodes[i]!;
    node.degree = d;
    if (d > maxDeg) maxDeg = d;
    if (i < realCount && d <= 1) {
      buffers.nodeAuxFlags[i] = buffers.nodeAuxFlags[i]! | AuxNodeFlag.PERIPHERAL;
    }
    if ((buffers.nodeFlags[i]! & NodeFlag.FUTURE) !== 0) continue;

    const cls = node.noteClass;
    if (
      (cls === 'moc' && d >= 4) ||
      (cls === 'project' && d >= 5) ||
      (cls === 'concept' && d >= 7) ||
      (cls === 'entity' && d >= 7) ||
      (cls === 'synthesis' && d >= 6)
    ) {
      buffers.nodeFlags[i] = buffers.nodeFlags[i]! | NodeFlag.HUB;
      node.isHub = true;
    } else if (cls === 'tag') {
      const lbl = node.label.toLowerCase();
      const isSpecificSub = lbl.startsWith('#sub/') || (!lbl.startsWith('#fmt/') && !lbl.startsWith('#rev/') && !lbl.startsWith('#dom/'));
      const promoteTag =
        (isSpecificSub && d >= 12 && d <= umbrellaLimit) ||
        (lbl.startsWith('#dom/') && d >= 18 && d <= Math.floor(realCount * 0.22));
      if (promoteTag) {
        buffers.nodeFlags[i] = buffers.nodeFlags[i]! | NodeFlag.HUB;
        node.isHub = true;
      } else {
        buffers.nodeFlags[i] = buffers.nodeFlags[i]! & ~NodeFlag.HUB;
        node.isHub = false;
      }
    }
  }

  const sortedReal = Array.from({ length: realCount }, (_, i) => i).sort(
    (a, b) => csrData.degrees[b]! - csrData.degrees[a]!,
  );
  const hubQuota = Math.max(1, Math.floor(realCount * 0.025));
  for (let k = 0; k < hubQuota && k < sortedReal.length; k++) {
    const idx = sortedReal[k]!;
    if (csrData.degrees[idx]! >= 4) {
      buffers.nodeFlags[idx] = buffers.nodeFlags[idx]! | NodeFlag.HUB;
      nodes[idx]!.isHub = true;
    }
  }
  for (let i = 0; i < totalNodes; i++) {
    buffers.nodeWeights[i] = csrData.degrees[i]! / maxDeg;
  }

  const hex0 = DEFAULT_THEME_CONFIG.defaultClusterPalette[0] ?? '#38BDF8';
  const rgb0 = hexToRgbNormalized(hex0);
  buffers.clusterColorsRgb[0] = rgb0[0];
  buffers.clusterColorsRgb[1] = rgb0[1];
  buffers.clusterColorsRgb[2] = rgb0[2];

  const clusters: FieldCluster[] = [
    {
      index: 0,
      id: 'leiden:0',
      label: 'Campo L1',
      sourceType: 'leiden',
      colorHex: hex0,
      colorRgb: rgb0,
      centroid: [0, 0, 0],
      attractorStrength: 0,
      radius: 30,
      memberCount: realCount,
      enabled: true,
      roiSelected: false,
    },
  ];

  return {
    schemaVersion: SCHEMA_VERSION,
    datasetId,
    nodes,
    edges,
    clusters,
    buffers,
    csr: csrData.full,
    generatedAt: Date.now(),
  };
}

export interface IncrementalVaultUpdate {
  dataset: GraphDataset;
  hasStructuralChanges: boolean;
  newCount: number;
  changedCount: number;
  modifiedNodeIndices: Uint32Array;
  newNodeStartIndex: number;
}

/**
 * Calcula un diff incremental respecto al dataset previo preservando el mapa mental:
 * - Copia posiciones 3D y flags PINNED de todos los nodos existentes
 * - Coloca nodos nuevos en el centroide ponderado de sus vecinos ya posicionados (+ jitter ~1.5u)
 * - Identifica índices nuevos o modificados para calentar localmente `T_i` (Régimen 3)
 */
export function buildIncrementalVaultUpdate(
  app: App,
  prev: GraphDataset,
  options: VaultGraphBuildOptions = {},
): IncrementalVaultUpdate {
  const next = buildVaultGraphDataset(app, options);

  const prevIdxById = new Map<string, number>();
  for (let i = 0; i < prev.nodes.length; i++) {
    const n = prev.nodes[i];
    if (n) prevIdxById.set(n.id, i);
  }

  // Firma estructural rápida por nodo (grado + suma de hashes de vecinos) para detectar enlaces modificados
  const buildNeighborSigs = (ds: GraphDataset): Map<string, string> => {
    const map = new Map<string, string>();
    const csr = ds.csr;
    if (!csr) return map;
    for (let i = 0; i < ds.nodes.length; i++) {
      const n = ds.nodes[i];
      if (!n) continue;
      const s = csr.offsets[i]!;
      const e = csr.offsets[i + 1]!;
      const nbIds: string[] = [];
      for (let k = s; k < e; k++) {
        const nb = ds.nodes[csr.neighbors[k]!];
        if (nb) nbIds.push(nb.id);
      }
      nbIds.sort();
      map.set(n.id, `${nbIds.length}:${nbIds.join('|')}`);
    }
    return map;
  };

  const prevSigs = buildNeighborSigs(prev);
  const nextSigs = buildNeighborSigs(next);

  const isNewNode = new Uint8Array(next.nodes.length);
  const modifiedList: number[] = [];
  let newCount = 0;
  let changedCount = 0;
  const rng = createDeterministicRng(Date.now() & 0xffffffff);

  for (let i = 0; i < next.nodes.length; i++) {
    const node = next.nodes[i]!;
    const oldIdx = prevIdxById.get(node.id);
    if (oldIdx !== undefined) {
      next.buffers.nodePositions[i * 3] = prev.buffers.nodePositions[oldIdx * 3]!;
      next.buffers.nodePositions[i * 3 + 1] = prev.buffers.nodePositions[oldIdx * 3 + 1]!;
      next.buffers.nodePositions[i * 3 + 2] = prev.buffers.nodePositions[oldIdx * 3 + 2]!;
      if (((prev.buffers.nodeFlags[oldIdx] ?? 0) & NodeFlag.PINNED) !== 0) {
        next.buffers.nodeFlags[i] = next.buffers.nodeFlags[i]! | NodeFlag.PINNED;
      }
      if (prevSigs.get(node.id) !== nextSigs.get(node.id)) {
        changedCount++;
        modifiedList.push(i);
      }
    } else {
      isNewNode[i] = 1;
      newCount++;
      modifiedList.push(i);
    }
  }

  // Posicionar nodos nuevos en el centroide ponderado de sus vecinos ya posicionados (Sección 4.2)
  const csr = next.csr;
  if (csr && newCount > 0) {
    for (let i = 0; i < next.nodes.length; i++) {
      if (!isNewNode[i]) continue;
      const s = csr.offsets[i]!;
      const e = csr.offsets[i + 1]!;
      let sx = 0;
      let sy = 0;
      let sz = 0;
      let sw = 0;
      for (let k = s; k < e; k++) {
        const nb = csr.neighbors[k]!;
        if (isNewNode[nb]) continue;
        const w = csr.weights[k]!;
        sx += next.buffers.nodePositions[nb * 3]! * w;
        sy += next.buffers.nodePositions[nb * 3 + 1]! * w;
        sz += next.buffers.nodePositions[nb * 3 + 2]! * w;
        sw += w;
      }
      if (sw > 0) {
        next.buffers.nodePositions[i * 3] = sx / sw + (rng() - 0.5) * 3.0;
        next.buffers.nodePositions[i * 3 + 1] = sy / sw + (rng() - 0.5) * 3.0;
        next.buffers.nodePositions[i * 3 + 2] = sz / sw + (rng() - 0.5) * 3.0;
      }
    }
  }

  const deletedCount = Math.max(0, prev.nodes.length - (next.nodes.length - newCount));
  const hasStructuralChanges =
    newCount > 0 ||
    deletedCount > 0 ||
    changedCount > 0 ||
    next.edges.length !== prev.edges.length;

  return {
    dataset: next,
    hasStructuralChanges,
    newCount,
    changedCount: changedCount + deletedCount,
    modifiedNodeIndices: new Uint32Array(modifiedList),
    // Pasar `next.nodes.length` para que la temperatura se asigne selectivamente vía `modifiedNodeIndices`
    newNodeStartIndex: next.nodes.length,
  };
}

function extractYamlTimestampMs(cache: CachedMetadata | null, fallbackMtimeMs: number): number {
  const fm = cache?.frontmatter;
  if (fm) {
    const rawDate = fm.updated ?? fm.created;
    if (typeof rawDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(rawDate.trim())) {
      const parsed = Date.parse(rawDate.trim());
      if (Number.isFinite(parsed)) return parsed;
    } else if (rawDate instanceof Date && Number.isFinite(rawDate.getTime())) {
      return rawDate.getTime();
    }
  }
  return fallbackMtimeMs;
}

function extractNormalizedTags(cache: CachedMetadata | null): string[] {
  if (!cache) return [];
  const set = new Set<string>();

  if (Array.isArray(cache.tags)) {
    for (let i = 0; i < cache.tags.length; i++) {
      const raw = cache.tags[i]?.tag;
      if (raw) set.add(raw.toLowerCase());
    }
  }

  const fmTags = cache.frontmatter?.tags as unknown;
  if (Array.isArray(fmTags)) {
    for (let i = 0; i < fmTags.length; i++) {
      const t = String(fmTags[i] ?? '').trim().toLowerCase();
      if (t) set.add(t.startsWith('#') ? t : `#${t}`);
    }
  } else if (typeof fmTags === 'string') {
    const parts = fmTags.split(/[,\s]+/);
    for (let i = 0; i < parts.length; i++) {
      const t = parts[i]!.trim().toLowerCase();
      if (t) set.add(t.startsWith('#') ? t : `#${t}`);
    }
  }

  return Array.from(set);
}

function buildEmptyVaultPlaceholder(datasetId: string): GraphDataset {
  const palette = DEFAULT_THEME_CONFIG.defaultClusterPalette;
  const c0Hex = palette[0] ?? '#38BDF8';
  const c1Hex = palette[1] ?? '#A855F7';
  const c0Rgb = hexToRgbNormalized(c0Hex);
  const c1Rgb = hexToRgbNormalized(c1Hex);

  const clusters: FieldCluster[] = [
    {
      index: 0,
      id: 'placeholder:0',
      label: 'Núcleo',
      sourceType: 'semantic',
      colorHex: c0Hex,
      colorRgb: c0Rgb,
      centroid: [-30, 0, 0],
      attractorStrength: 0,
      radius: 25,
      memberCount: 2,
      enabled: true,
    },
    {
      index: 1,
      id: 'placeholder:1',
      label: 'Puentes',
      sourceType: 'semantic',
      colorHex: c1Hex,
      colorRgb: c1Rgb,
      centroid: [30, 0, 0],
      attractorStrength: 0,
      radius: 25,
      memberCount: 2,
      enabled: true,
    },
  ];

  const nodes: GraphNode[] = [
    { index: 0, id: 'demo-a', label: 'Crea tu primera nota', clusterId: 0, degree: 1 },
    { index: 1, id: 'demo-b', label: 'Enlázala con [[wikilinks]]', clusterId: 0, degree: 2, isHub: true },
    { index: 2, id: 'demo-c', label: 'Explora campos 3D', clusterId: 1, degree: 2 },
    { index: 3, id: 'demo-d', label: '[[Concepto futuro]]', clusterId: 15, degree: 1, isFuture: true },
  ];

  const edges: GraphEdge[] = [
    { index: 0, sourceIndex: 0, targetIndex: 1, weight: 0.9, kindFlags: EdgeKindFlag.EXPLICIT_LINK },
    { index: 1, sourceIndex: 1, targetIndex: 2, weight: 0.6, kindFlags: EdgeKindFlag.BIDIRECTIONAL },
    { index: 2, sourceIndex: 2, targetIndex: 3, weight: 0.25, kindFlags: EdgeKindFlag.FUTURE_LINK },
  ];

  const buffers = allocateSimulationBuffers(nodes.length, edges.length, 16);
  buffers.nodePositions.set([-40, 6, 0, -12, -4, 4, 18, 4, -4, 48, -6, 0]);
  buffers.nodeClusterIds.set([0, 0, 1, 15]);
  buffers.nodeFlags.set([0, NodeFlag.HUB, 0, NodeFlag.FUTURE]);
  buffers.nodeRadii.set([1.4, 2.2, 1.6, 1.1]);
  buffers.edgeSources.set([0, 1, 2]);
  buffers.edgeTargets.set([1, 2, 3]);
  buffers.edgeWeights.set([0.9, 0.6, 0.25]);
  buffers.edgeKindFlags.set([
    EdgeKindFlag.EXPLICIT_LINK,
    EdgeKindFlag.BIDIRECTIONAL,
    EdgeKindFlag.FUTURE_LINK,
  ]);
  buffers.clusterColorsRgb.set(c0Rgb, 0);
  buffers.clusterColorsRgb.set(c1Rgb, 3);

  return {
    schemaVersion: SCHEMA_VERSION,
    datasetId,
    nodes,
    edges,
    clusters,
    buffers,
    generatedAt: Date.now(),
  };
}
