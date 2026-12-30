import {
  AuxNodeFlag,
  DEFAULT_THEME_CONFIG,
  EdgeKindFlag,
  NodeFlag,
  TYPED_PREDICATES,
  allocateSimulationBuffers,
  fillEdgeRelTypes,
  buildCsrAndMasses,
  buildUndirectedNeighborSets,
  canonicalizeClass,
  classIndexOf,
  cocitationScore,
  cosineSimilarity,
  createDeterministicRng,
  hexToRgbNormalized,
  packNewNodesAtEnd,
  parseTypedPredicates,
  sparsifyCompositeEdges,
  type FieldCluster,
  type GraphDataset,
  type GraphEdge,
  type GraphNode,
  type RawPairSignal,
} from '@core-graph';
import type { App, CachedMetadata } from 'obsidian';

const SCHEMA_VERSION = 2;

function cleanYamlString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Etiqueta legible de una esfera: `frontmatter.titulo`, luego `frontmatter.title`
 * (cadenas no vacías tras recortar), y si no hay ninguna, `file.basename`.
 */
export function resolveSphereLabel(
  frontmatter: Record<string, unknown> | null | undefined,
  basename: string,
): string {
  return cleanYamlString(frontmatter?.titulo) ?? cleanYamlString(frontmatter?.title) ?? basename;
}

/**
 * ID de registro (`ESC-0001`, `CHAT-0001`, …) desde `frontmatter.id`; si falta,
 * el prefijo de registro del nombre de archivo, o el propio `basename`.
 */
export function resolveRegistryId(
  frontmatter: Record<string, unknown> | null | undefined,
  basename: string,
): string {
  const explicit = cleanYamlString(frontmatter?.id);
  if (explicit) return explicit;
  const m = /^([A-Za-z]{2,8}-\d{2,})/.exec(basename);
  return m?.[1] ?? basename;
}

export interface VaultGraphBuildOptions {
  hideSources?: boolean;
  embeddings?: Map<string, ArrayLike<number>>;
  indiceMeta?: GraphDataset['indiceMeta'];
}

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
  const allFiles = app.vault.getMarkdownFiles();
  const files = allFiles.filter((f) => {
    const p = f.path;
    if (p.startsWith('00_Meta/') || p.startsWith('_pipeline/')) return false;
    if (hideSources && p.startsWith('90_Fuentes/')) return false;
    return true;
  });
  const datasetId = `vault:${app.vault.getName()}${hideSources ? ':distilled' : ''}`;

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

    const fm = cache?.frontmatter ?? null;
    const fmDomain = typeof fm?.domain === 'string' ? fm.domain : topFolder;
    const ontologyClass = canonicalizeClass(fm?.class) ?? inferClassFromPath(file.path);
    const classIndex = classIndexOf(ontologyClass);
    const typed = parseTypedPredicates(fm as Record<string, unknown> | null);

    const registryId = resolveRegistryId(fm as Record<string, unknown> | null, file.basename);

    nodes.push({
      index: idx,
      id: file.path,
      // Etiqueta visible: título YAML limpio (`titulo` / `title`) antes del nombre de archivo.
      label: resolveSphereLabel(fm as Record<string, unknown> | null, file.basename),
      registryId,
      clusterId: 0,
      hostRef: file.path,
      domain: fmDomain,
      tags,
      degree: 0,
      ontologyClass,
      classIndex,
      subtipo: typeof fm?.subtipo === 'string' ? fm.subtipo : undefined,
      registro: typeof fm?.registro === 'string' ? fm.registro : undefined,
      sourceId: typeof fm?.source_id === 'string' ? fm.source_id : typeof fm?.id === 'string' ? fm.id : undefined,
      sourceSha256: typeof fm?.source_sha256 === 'string' ? fm.source_sha256 : undefined,
      typedOutgoing: TYPED_PREDICATES.flatMap((pred) =>
        typed[pred].map((targetLabel) => ({ predicate: pred, targetId: targetLabel, targetLabel })),
      ),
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
      hostRef: futureName,
      domain: 'Futuros [[?]]',
      degree: 0,
      isFuture: true,
      recency: 0.92,
      infoDensity: 0.08,
    });
  }

  const totalNodes = nodes.length;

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

  // Predicados tipados del YAML (además de resolvedLinks)
  const predicateByPair = new Map<number, string>();
  for (let i = 0; i < realCount; i++) {
    const node = nodes[i];
    if (!node?.typedOutgoing) continue;
    for (const link of node.typedOutgoing) {
      const dstFile = app.metadataCache.getFirstLinkpathDest(link.targetLabel, node.id);
      if (!dstFile) continue;
      const dstIdx = pathToIndex.get(dstFile.path);
      if (dstIdx === undefined || dstIdx === i) continue;
      link.targetId = dstFile.path;
      // La resolución ya ocurrió con el destino del wikilink; para mostrar usamos la etiqueta legible del destino.
      const dstNode = nodes[dstIdx];
      if (dstNode) link.targetLabel = dstNode.label;
      const u = i < dstIdx ? i : dstIdx;
      const v = i < dstIdx ? dstIdx : i;
      const key = u * totalNodes + v;
      predicateByPair.set(key, link.predicate);
      const existing = pairMap.get(key);
      if (!existing) {
        pairMap.set(key, {
          source: i,
          target: dstIdx,
          hasExplicitLink: true,
          hasEmbed: embedPairSet.has(key),
          mentionCount: 1,
          isReciprocal: false,
          cocitationScore: 0,
          tagIdfCosine: 0,
          semanticCosine: 0,
        });
      } else {
        existing.hasExplicitLink = true;
      }
    }
  }

  // Incoming typed edges
  for (let i = 0; i < realCount; i++) {
    nodes[i]!.typedIncoming = [];
  }
  for (let i = 0; i < realCount; i++) {
    const src = nodes[i];
    if (!src?.typedOutgoing) continue;
    for (const link of src.typedOutgoing) {
      const dstIdx = pathToIndex.get(link.targetId);
      if (dstIdx === undefined) continue;
      const dst = nodes[dstIdx];
      if (!dst) continue;
      if (!dst.typedIncoming) dst.typedIncoming = [];
      dst.typedIncoming.push({ predicate: link.predicate, sourceId: src.id, sourceLabel: src.label });
    }
  }

  // Co-citación real sobre el grafo de enlaces explícitos
  const neighborSets = buildUndirectedNeighborSets(realCount, Array.from(pairMap.values()));
  pairMap.forEach((sig, key) => {
    if (sig.source < realCount && sig.target < realCount) {
      sig.cocitationScore = cocitationScore(neighborSets, sig.source, sig.target);
    }
    void key;
  });
  for (let i = 0; i < realCount; i++) {
    const ni = neighborSets[i]!;
    if (ni.size < 2) continue;
    const neigh = Array.from(ni);
    for (let a = 0; a < neigh.length; a++) {
      for (let b = a + 1; b < neigh.length; b++) {
        const u = neigh[a]! < neigh[b]! ? neigh[a]! : neigh[b]!;
        const v = neigh[a]! < neigh[b]! ? neigh[b]! : neigh[a]!;
        const key = u * totalNodes + v;
        const score = cocitationScore(neighborSets, u, v);
        if (score < 0.18) continue;
        const existing = pairMap.get(key);
        if (existing) existing.cocitationScore = Math.max(existing.cocitationScore, score);
        else {
          pairMap.set(key, {
            source: u,
            target: v,
            hasExplicitLink: false,
            hasEmbed: false,
            mentionCount: 0,
            isReciprocal: false,
            cocitationScore: score,
            tagIdfCosine: 0,
            semanticCosine: 0,
          });
        }
      }
    }
  }

  if (options.embeddings && options.embeddings.size > 0) {
    pairMap.forEach((sig) => {
      const a = nodes[sig.source];
      const b = nodes[sig.target];
      if (!a || !b) return;
      const ea = options.embeddings!.get(a.id);
      const eb = options.embeddings!.get(b.id);
      if (ea && eb) sig.semanticCosine = cosineSimilarity(ea, eb);
    });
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
  const buffers = allocateSimulationBuffers(totalNodes, sparsified.length, 16);

  // Nube inicial caótica determinista (sin hemisferios artificiales)
  for (let i = 0; i < totalNodes; i++) {
    const isFut = i >= realCount;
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
      buffers.nodeClassIds[i] = 7;
      buffers.nodeRecency[i] = 0.92;
      buffers.nodeInfoDensity[i] = 0.08;
    } else {
      buffers.nodeClassIds[i] = nodes[i]?.classIndex ?? 7;
      const rec = (rawRecencyValues[i]! - minMtime) / mtimeSpan;
      const dens = Math.min(1, rawSizeValues[i]! / maxSize);
      buffers.nodeRecency[i] = rec;
      buffers.nodeInfoDensity[i] = dens;
      nodes[i]!.recency = rec;
      nodes[i]!.infoDensity = dens;
    }
  }

  const edges: GraphEdge[] = new Array(sparsified.length);
  for (let e = 0; e < sparsified.length; e++) {
    const item = sparsified[e]!;
    buffers.edgeSources[e] = item.source;
    buffers.edgeTargets[e] = item.target;
    buffers.edgeWeights[e] = item.weight;
    buffers.edgeKindFlags[e] = item.kindFlags;
    const u = item.source < item.target ? item.source : item.target;
    const v = item.source < item.target ? item.target : item.source;
    const pred = predicateByPair.get(u * totalNodes + v);
    edges[e] = {
      index: e,
      sourceIndex: item.source,
      targetIndex: item.target,
      weight: item.weight,
      kindFlags: pred ? item.kindFlags | EdgeKindFlag.TYPED_PREDICATE : item.kindFlags,
      predicate: pred,
    };
    if (pred) buffers.edgeKindFlags[e] = edges[e]!.kindFlags;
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

  // Marcar Top-2% por grado como hubs y notas con grado <= 1 como periferia
  const sortedReal = Array.from({ length: realCount }, (_, i) => i).sort(
    (a, b) => csrData.degrees[b]! - csrData.degrees[a]!,
  );
  const hubQuota = Math.max(1, Math.floor(realCount * 0.025));
  let maxDeg = 1;
  for (let i = 0; i < totalNodes; i++) {
    const d = csrData.degrees[i]!;
    nodes[i]!.degree = d;
    if (d > maxDeg) maxDeg = d;
    if (i < realCount && d <= 1) {
      buffers.nodeAuxFlags[i] = buffers.nodeAuxFlags[i]! | AuxNodeFlag.PERIPHERAL;
    }
  }
  for (let k = 0; k < hubQuota && k < sortedReal.length; k++) {
    const idx = sortedReal[k]!;
    if (csrData.degrees[idx]! >= 3) {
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
    ontologyVersion: 2,
    indiceMeta: options.indiceMeta,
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

  const prevIds = new Set(prevIdxById.keys());
  const newNodeStartIndex = packNewNodesAtEnd(next, prevIds);
  if (next.csr) {
    const rebuilt = buildCsrAndMasses(
      next.nodes.length,
      next.buffers.edgeSources,
      next.buffers.edgeTargets,
      next.buffers.edgeWeights,
      next.buffers.edgeKindFlags,
      next.buffers.nodeFlags,
      next.buffers.nodeInfoDensity,
    );
    next.csr = rebuilt.full;
    next.buffers.nodeMasses.set(rebuilt.masses);
    next.buffers.nodeRadii.set(rebuilt.radii);
  }

  const remappedModified: number[] = [];
  for (let i = 0; i < next.nodes.length; i++) {
    const node = next.nodes[i]!;
    const oldIdx = prevIdxById.get(node.id);
    if (oldIdx === undefined) remappedModified.push(i);
    else if (prevSigs.get(node.id) !== nextSigs.get(node.id)) remappedModified.push(i);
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
    modifiedNodeIndices: new Uint32Array(remappedModified),
    newNodeStartIndex,
  };
}

function inferClassFromPath(filePath: string): string | undefined {
  if (filePath.startsWith('10_MOCs/')) return 'moc';
  if (filePath.startsWith('20_Conceptos/')) return 'concept';
  if (filePath.startsWith('30_Entidades/')) return 'entity';
  if (filePath.startsWith('40_Proyectos/')) return 'project';
  if (filePath.startsWith('50_Sintesis/')) return 'synthesis';
  if (filePath.startsWith('60_Escritos/')) return 'escrito';
  if (filePath.startsWith('90_Fuentes/')) return 'source';
  return undefined;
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
  fillEdgeRelTypes(buffers, edges);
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
