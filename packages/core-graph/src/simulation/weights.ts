import {
  EdgeDirection,
  EdgeKindFlag,
  NodeFlag,
  type CsrAdjacency,
} from '../types';

export interface CompositeWeightParams {
  alphaLink: number;
  betaRecip: number;
  gammaCocit: number;
  deltaTag: number;
  epsilonSem: number;
  kappaCompress: number;
  implicitMinWeight: number;
  implicitTopK: number;
  lambdaDegree: number;
  lambdaInfo: number;
}

export const DEFAULT_WEIGHT_PARAMS: CompositeWeightParams = {
  alphaLink: 0.45,
  betaRecip: 0.20,
  gammaCocit: 0.15,
  deltaTag: 0.15,
  epsilonSem: 0.05,
  kappaCompress: 0.35,
  implicitMinWeight: 0.12,
  implicitTopK: 8,
  lambdaDegree: 1.25,
  lambdaInfo: 0.85,
};

export interface RawPairSignal {
  source: number;
  target: number;
  hasExplicitLink: boolean;
  hasEmbed: boolean;
  mentionCount: number;
  isReciprocal: boolean;
  cocitationScore: number;
  tagIdfCosine: number;
  semanticCosine: number;
  isFutureLink?: boolean;
}

export interface SparsifiedEdge {
  source: number;
  target: number;
  weight: number;
  kindFlags: number;
}

export interface RealAndFullCsr {
  full: CsrAdjacency;
  realOffsets: Uint32Array;
  realNeighbors: Uint32Array;
  realWeights: Float32Array;
  realNodeIndices: Uint32Array;
  realIndexMap: Int32Array; // globalIdx -> compact real index (-1 if FUTURE)
  realCount: number;
  degrees: Uint32Array;
  weightedDegree: Float32Array;
  masses: Float32Array;
  radii: Float32Array;
}

/**
 * Calcula el peso compuesto hiperbólico `w_ij = s_ij / (s_ij + kappa_w)` ∈ (0, 1).
 */
export function computeCompositeEdgeWeight(
  signal: RawPairSignal,
  params: CompositeWeightParams = DEFAULT_WEIGHT_PARAMS,
): number {
  const eLink = Math.min(
    1.0,
    (signal.hasExplicitLink ? 0.55 : 0.0) +
      (signal.hasEmbed ? 0.25 : 0.0) +
      0.10 * Math.log1p(Math.max(0, signal.mentionCount)),
  );
  const eRecip = signal.isReciprocal ? 1.0 : 0.0;
  const eCocit = Math.max(0, Math.min(1, signal.cocitationScore));
  const eTag = Math.max(0, Math.min(1, signal.tagIdfCosine));
  const eSem = Math.max(0, Math.min(1, signal.semanticCosine));

  const s =
    params.alphaLink * eLink +
    params.betaRecip * eRecip +
    params.gammaCocit * eCocit +
    params.deltaTag * eTag +
    params.epsilonSem * eSem;

  if (s <= 0) return 0;
  return s / (s + params.kappaCompress);
}

/**
 * Aplica esparsificación obligatoria:
 * - 100% enlaces explícitos (`EXPLICIT_LINK` / `EMBED`) y enlaces a futuros (`FUTURE_LINK`).
 * - Implícitas: solo `w_ij >= implicitMinWeight` y Top-K por nodo.
 * - Devuelve aristas ordenadas por `weight` descendente para presupuesto O(1) en GPU.
 */
export function sparsifyCompositeEdges(
  nodeCount: number,
  signals: RawPairSignal[],
  params: CompositeWeightParams = DEFAULT_WEIGHT_PARAMS,
): SparsifiedEdge[] {
  const kept: SparsifiedEdge[] = [];
  const implicitBuckets: Array<Array<{ target: number; weight: number; kindFlags: number }>> =
    Array.from({ length: nodeCount }, () => []);

  for (let i = 0; i < signals.length; i++) {
    const sig = signals[i];
    if (!sig || sig.source === sig.target) continue;

    if (sig.isFutureLink) {
      kept.push({
        source: sig.source,
        target: sig.target,
        weight: 0.22,
        kindFlags: EdgeKindFlag.FUTURE_LINK,
      });
      continue;
    }

    const weight = computeCompositeEdgeWeight(sig, params);
    let kindFlags = 0;
    if (sig.hasExplicitLink) kindFlags |= EdgeKindFlag.EXPLICIT_LINK;
    if (sig.hasEmbed) kindFlags |= EdgeKindFlag.EMBED;
    if (sig.isReciprocal) kindFlags |= EdgeKindFlag.BIDIRECTIONAL;
    if (sig.tagIdfCosine > 0.05) kindFlags |= EdgeKindFlag.SHARED_TAG;
    if (sig.semanticCosine > 0.05 || sig.cocitationScore > 0.05) {
      kindFlags |= EdgeKindFlag.SEMANTIC;
    }

    if (sig.hasExplicitLink || sig.hasEmbed) {
      kept.push({
        source: sig.source,
        target: sig.target,
        weight: Math.max(0.08, weight),
        kindFlags,
      });
    } else if (weight >= params.implicitMinWeight) {
      const bucket = implicitBuckets[sig.source];
      if (bucket) {
        bucket.push({ target: sig.target, weight, kindFlags });
      }
    }
  }

  for (let u = 0; u < nodeCount; u++) {
    const list = implicitBuckets[u];
    if (!list || list.length === 0) continue;
    list.sort((a, b) => b.weight - a.weight);
    const take = Math.min(params.implicitTopK, list.length);
    for (let j = 0; j < take; j++) {
      const item = list[j]!;
      kept.push({
        source: u,
        target: item.target,
        weight: item.weight,
        kindFlags: item.kindFlags,
      });
    }
  }

  kept.sort((a, b) => b.weight - a.weight);
  return kept;
}

/**
 * Construye el grafo CSR completo (con direccionalidad para Pathfinder y foco)
 * y el subgrafo CSR estrictamente real (excluyendo `NodeFlag.FUTURE`),
 * más masas logarítmicas `m_i = 1 + 1.25 ln(1 + k_i) + 0.85 I_i` y radios.
 */
export function buildCsrAndMasses(
  nodeCount: number,
  edgeSources: Uint32Array,
  edgeTargets: Uint32Array,
  edgeWeights: Float32Array,
  edgeKindFlags: Uint8Array,
  nodeFlags: Uint8Array,
  nodeInfoDensity: Float32Array,
  params: CompositeWeightParams = DEFAULT_WEIGHT_PARAMS,
): RealAndFullCsr {
  const edgeCount = edgeSources.length;

  // Mapear nodos reales (no FUTURE) a índices compactos [0..realCount-1]
  const realIndexMap = new Int32Array(nodeCount);
  realIndexMap.fill(-1);
  let realCount = 0;
  for (let i = 0; i < nodeCount; i++) {
    if (((nodeFlags[i] ?? 0) & NodeFlag.FUTURE) === 0) {
      realIndexMap[i] = realCount++;
    }
  }
  const realNodeIndices = new Uint32Array(realCount);
  for (let i = 0; i < nodeCount; i++) {
    const ri = realIndexMap[i]!;
    if (ri >= 0) realNodeIndices[ri] = i;
  }

  const degrees = new Uint32Array(nodeCount);
  const realDeg = new Uint32Array(realCount);
  const weightedDegree = new Float32Array(nodeCount);

  for (let e = 0; e < edgeCount; e++) {
    const u = edgeSources[e]!;
    const v = edgeTargets[e]!;
    if (u >= nodeCount || v >= nodeCount || u === v) continue;
    const w = edgeWeights[e]!;
    const fl = edgeKindFlags[e]!;

    degrees[u] = degrees[u]! + 1;
    degrees[v] = degrees[v]! + 1;

    const isFutureEdge =
      (fl & EdgeKindFlag.FUTURE_LINK) !== 0 ||
      realIndexMap[u]! < 0 ||
      realIndexMap[v]! < 0;

    if (!isFutureEdge) {
      const ru = realIndexMap[u]!;
      const rv = realIndexMap[v]!;
      realDeg[ru] = realDeg[ru]! + 1;
      realDeg[rv] = realDeg[rv]! + 1;
      weightedDegree[u] = weightedDegree[u]! + w;
      weightedDegree[v] = weightedDegree[v]! + w;
    }
  }

  const offsets = new Uint32Array(nodeCount + 1);
  for (let i = 0; i < nodeCount; i++) {
    offsets[i + 1] = offsets[i]! + degrees[i]!;
  }
  const realOffsets = new Uint32Array(realCount + 1);
  for (let i = 0; i < realCount; i++) {
    realOffsets[i + 1] = realOffsets[i]! + realDeg[i]!;
  }

  const totalHalfEdges = offsets[nodeCount]!;
  const neighbors = new Uint32Array(totalHalfEdges);
  const edgeIndices = new Uint32Array(totalHalfEdges);
  const directions = new Uint8Array(totalHalfEdges);
  const weights = new Float32Array(totalHalfEdges);

  const totalRealHalfEdges = realOffsets[realCount]!;
  const realNeighbors = new Uint32Array(totalRealHalfEdges);
  const realWeights = new Float32Array(totalRealHalfEdges);

  const curFull = new Uint32Array(offsets.subarray(0, nodeCount));
  const curReal = new Uint32Array(realOffsets.subarray(0, realCount));

  for (let e = 0; e < edgeCount; e++) {
    const u = edgeSources[e]!;
    const v = edgeTargets[e]!;
    if (u >= nodeCount || v >= nodeCount || u === v) continue;
    const w = edgeWeights[e]!;
    const fl = edgeKindFlags[e]!;
    const isBi = (fl & EdgeKindFlag.BIDIRECTIONAL) !== 0;

    const pu = curFull[u]!;
    curFull[u] = pu + 1;
    neighbors[pu] = v;
    edgeIndices[pu] = e;
    directions[pu] = isBi ? EdgeDirection.BIDIRECTIONAL : EdgeDirection.OUTGOING;
    weights[pu] = w;

    const pv = curFull[v]!;
    curFull[v] = pv + 1;
    neighbors[pv] = u;
    edgeIndices[pv] = e;
    directions[pv] = isBi ? EdgeDirection.BIDIRECTIONAL : EdgeDirection.INCOMING;
    weights[pv] = w;

    const isFutureEdge =
      (fl & EdgeKindFlag.FUTURE_LINK) !== 0 ||
      realIndexMap[u]! < 0 ||
      realIndexMap[v]! < 0;

    if (!isFutureEdge) {
      const ru = realIndexMap[u]!;
      const rv = realIndexMap[v]!;
      const pru = curReal[ru]!;
      curReal[ru] = pru + 1;
      realNeighbors[pru] = rv;
      realWeights[pru] = w;

      const prv = curReal[rv]!;
      curReal[rv] = prv + 1;
      realNeighbors[prv] = ru;
      realWeights[prv] = w;
    }
  }

  // Masa gravitatoria logarítmica unificada con el radio visual multi-escala
  const masses = new Float32Array(nodeCount);
  const radii = new Float32Array(nodeCount);
  for (let i = 0; i < nodeCount; i++) {
    const isFut = ((nodeFlags[i] ?? 0) & NodeFlag.FUTURE) !== 0;
    const k = weightedDegree[i]!;
    const info = nodeInfoDensity[i] ?? 0.35;
    const mass = isFut
      ? 1.0
      : 1.0 + params.lambdaDegree * Math.log1p(k) + params.lambdaInfo * info;
    masses[i] = mass;
    radii[i] = isFut ? 1.02 : Math.min(5.2, 0.46 + Math.pow(Math.max(0, mass - 0.6), 1.08) * 0.43);
  }

  return {
    full: { offsets, neighbors, edgeIndices, directions, weights },
    realOffsets,
    realNeighbors,
    realWeights,
    realNodeIndices,
    realIndexMap,
    realCount,
    degrees,
    weightedDegree,
    masses,
    radii,
  };
}

/**
 * Calcula el puntaje de "nodo bisagra / puente inter-zona" (0..1)
 * usando diversidad de comunidades vecinas y fracción de peso inter-zona.
 */
export function computeBridgeScores(
  nodeCount: number,
  csr: CsrAdjacency,
  nodeClusterIds: Uint32Array,
  nodeFlags: Uint8Array,
  outBridgeScore: Float32Array,
): void {
  const seenCluster = new Int32Array(64);
  seenCluster.fill(-1);

  for (let i = 0; i < nodeCount; i++) {
    if (((nodeFlags[i] ?? 0) & NodeFlag.FUTURE) !== 0) {
      outBridgeScore[i] = 0;
      continue;
    }
    const myC = nodeClusterIds[i]!;
    const start = csr.offsets[i]!;
    const end = csr.offsets[i + 1]!;
    if (start === end) {
      outBridgeScore[i] = 0;
      continue;
    }

    let totalW = 0;
    let crossW = 0;
    let distinctForeign = 0;

    for (let k = start; k < end; k++) {
      const nb = csr.neighbors[k]!;
      if (((nodeFlags[nb] ?? 0) & NodeFlag.FUTURE) !== 0) continue;
      const w = csr.weights[k]!;
      const nc = nodeClusterIds[nb]!;
      totalW += w;
      if (nc !== myC) {
        crossW += w;
        const slot = nc & 63;
        if (seenCluster[slot] !== i) {
          seenCluster[slot] = i;
          distinctForeign++;
        }
      }
    }

    if (totalW <= 0 || crossW <= 0) {
      outBridgeScore[i] = 0;
    } else {
      const crossFrac = crossW / totalW;
      const diversity = Math.min(1.0, distinctForeign / 3.0);
      outBridgeScore[i] = Math.min(1.0, crossFrac * 0.65 + diversity * 0.35);
    }
  }
}

const DOMAIN_PRETTY_LABELS: Record<string, string> = {
  ingenieria_software: 'Ingeniería',
  ia_modelos: 'IA y Modelos',
  grafos_3d: 'Grafos 3D',
  ciencia_salud: 'Ciencia y Salud',
  neurociencia_cognicion: 'Neurociencia',
  negocios_finanzas: 'Negocios',
  diseno_creatividad: 'Diseño',
  educacion_estudio: 'Estudio',
  productividad_sistemas: 'Sistemas PKM',
  escritura_comunicacion: 'Escritura',
  vida_practica: 'Vida Práctica',
  referencia_general: 'Referencia',
};

const SUBTAG_PRETTY_LABELS: Record<string, string> = {
  'sub/nutricion_macros': 'Nutrición y Macros',
  'sub/nutricion_ejercicio': 'Nutrición y Entreno',
  'sub/hipertrofia_fuerza': 'Hipertrofia y Fuerza',
  'sub/suplementacion_bio': 'Suplementación',
  'sub/dermatologia_cuidado': 'Cuidado y Piel',
  'sub/oftalmologia_vision': 'Salud Visual',
  'sub/sueno_descanso': 'Sueño y Ritmos',
  'sub/clinica_sintomas': 'Clínica y Salud',
  'sub/credito_banca': 'Crédito y Banca',
  'sub/salario_carrera': 'Salario y Carrera',
  'sub/cripto_defi': 'Cripto y DeFi',
  'sub/finanzas_inversion': 'Inversión y Finanzas',
  'sub/impuestos_legal': 'Impuestos y Legal',
  'sub/estrategia_producto': 'Estrategia',
  'sub/ventas_marketing': 'Ventas y Marketing',
  'sub/vinculos_emociones': 'Amor y Vínculos',
  'sub/ausencia_duelo': 'Ausencia y Duelo',
  'sub/memoria_tiempo': 'Memoria y Tiempo',
  'sub/existencialismo': 'Existencialismo',
  'sub/literatura_poesia': 'Poesía y Lírica',
  'sub/identidad_proposito': 'Identidad',
  'sub/suenos_inconsciente': 'Sueños y Mente',
  'sub/psicologia_habitos': 'Psicología y Hábitos',
  'sub/filosofia_etica': 'Filosofía y Ética',
  'sub/idiomas_comunicacion': 'Idiomas y Estilo',
  'sub/investigacion_academica': 'Investigación',
  'sub/ecosistema_apple': 'Ecosistema Apple',
  'sub/hardware_tecnologia': 'Hardware',
  'sub/arquitectura_web': 'Arquitectura Web',
  'sub/python_datos': 'Python y Datos',
  'sub/grafos_shaders_3d': 'Grafos 3D y GPU',
  'sub/prompts_agentes': 'Agentes y Prompts',
  'sub/modelos_llm': 'Modelos LLM',
  'sub/pkm_obsidian': 'Obsidian y PKM',
  'sub/seguridad_privacidad': 'Seguridad Digital',
  'sub/ux_ui_visual': 'Diseño UX-UI',
  'sub/fotografia_camaras': 'Foto y Video',
  'sub/audio_video_3d': 'Audiovisual 3D',
  'sub/automoviles_4x4': 'Automóviles 4×4',
  'sub/viajes_movilidad': 'Viajes y Migración',
  'sub/hogar_cocina': 'Cocina y Hogar',
  'sub/entretenimiento_cultura': 'Cultura',
  'sub/videojuegos_cultura': 'Videojuegos',
  'sub/musica_sonido': 'Música y Sonido',
};

function prettifySubTag(raw: string): string {
  const norm = raw.startsWith('#') ? raw.slice(1).toLowerCase() : raw.toLowerCase();
  if (SUBTAG_PRETTY_LABELS[norm]) return SUBTAG_PRETTY_LABELS[norm]!;
  return norm
    .replace(/^sub\//, '')
    .split(/[_-]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ')
    .slice(0, 20);
}

/**
 * Deriva una etiqueta legible y única para una comunidad emergente de Leiden (`L1..Lk`)
 * priorizando el sub-área temática (`sub/*`), Sub-MOC/concepto dominante y dominio real,
 * garantizando que dos campos distintos nunca repitan el mismo nombre.
 */
export function deriveSemanticClusterLabel(
  nodes: ReadonlyArray<{ domain?: string; label: string; degree: number; noteClass?: string; tags?: string[] }>,
  clusterIds: Uint32Array,
  clusterIdx: number,
  usedNames?: Set<string>,
): string {
  const subCounts = new Map<string, number>();
  const domCounts = new Map<string, number>();
  const anchorCandidates: Array<{ name: string; score: number }> = [];
  let total = 0;

  for (let i = 0; i < nodes.length; i++) {
    if (clusterIds[i] !== clusterIdx) continue;
    const n = nodes[i]!;
    total++;

    if (Array.isArray(n.tags)) {
      for (let t = 0; t < n.tags.length; t++) {
        const raw = String(n.tags[t] ?? '').trim().toLowerCase();
        const clean = raw.startsWith('#') ? raw.slice(1) : raw;
        if (clean.startsWith('sub/')) {
          subCounts.set(clean, (subCounts.get(clean) ?? 0) + 1);
        }
      }
    }

    const dom = n.domain?.trim();
    if (dom && dom !== 'Raíz' && dom !== 'Tag' && dom !== 'Futuros' && dom !== 'Futuros [[?]]' && dom !== 'referencia_general') {
      domCounts.set(dom, (domCounts.get(dom) ?? 0) + 1);
    }

    const cls = n.noteClass;
    if (cls === 'moc' || cls === 'concept' || cls === 'project' || cls === 'entity') {
      const clean = n.label
        .replace(/^(MOC\s*[-·]\s*|Proyecto\s*[-·]\s*|Síntesis\s*[-·]\s*)/i, '')
        .trim();
      if (clean && !clean.toLowerCase().startsWith('referencia')) {
        const clsWeight = cls === 'moc' ? 1.55 : cls === 'concept' ? 1.25 : cls === 'project' ? 1.15 : 0.9;
        anchorCandidates.push({ name: clean.slice(0, 20), score: (n.degree + 2) * clsWeight });
      }
    }
  }

  const pickUnused = (name: string): string | null => {
    const key = name.toLowerCase();
    if (!usedNames || !usedNames.has(key)) {
      usedNames?.add(key);
      return `L${clusterIdx + 1} · ${name}`;
    }
    return null;
  };

  // 1. Sub-área `sub/*` dominante (refleja la especificidad semántica cuando un dominio se desdobla en varios campos)
  const rankedSubs = Array.from(subCounts.entries()).sort((a, b) => b[1] - a[1]);
  for (let i = 0; i < Math.min(3, rankedSubs.length); i++) {
    const [subTag, cnt] = rankedSubs[i]!;
    if (cnt >= Math.max(3, total * 0.16)) {
      const pretty = prettifySubTag(subTag);
      const res = pickUnused(pretty);
      if (res) return res;
    }
  }

  // 2. Ancla ontológica dominante (Sub-MOC / Concepto / Proyecto más conectado dentro del campo)
  anchorCandidates.sort((a, b) => b.score - a.score);
  for (let i = 0; i < Math.min(4, anchorCandidates.length); i++) {
    const res = pickUnused(anchorCandidates[i]!.name);
    if (res) return res;
  }

  // 3. Dominio dominante (si aún no fue usado por otro campo)
  const rankedDoms = Array.from(domCounts.entries()).sort((a, b) => b[1] - a[1]);
  for (let i = 0; i < Math.min(2, rankedDoms.length); i++) {
    const [dom, cnt] = rankedDoms[i]!;
    if (cnt >= Math.max(2, total * 0.20)) {
      const pretty =
        DOMAIN_PRETTY_LABELS[dom] ??
        dom.replace(/^\d+[-_]/, '').replace(/[_-]+/g, ' ').slice(0, 18);
      const res = pickUnused(pretty);
      if (res) return res;
    }
  }

  // 4. Fallback compuesto si ya existía el nombre base
  if (rankedSubs.length > 0) {
    return `L${clusterIdx + 1} · ${prettifySubTag(rankedSubs[0]![0])}`;
  }
  if (rankedDoms.length > 0) {
    const dom = rankedDoms[0]![0];
    const pretty = DOMAIN_PRETTY_LABELS[dom] ?? dom.slice(0, 18);
    return `L${clusterIdx + 1} · ${pretty}`;
  }
  return `Campo L${clusterIdx + 1}`;
}
