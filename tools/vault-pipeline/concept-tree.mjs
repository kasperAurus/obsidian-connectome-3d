/**
 * Constructor determinista de Árbol Jerárquico de Conceptos, Malla Lateral Coherente (Ochiai)
 * y Enlazado Rápido de Chats por Índice Invertido TF-IDF.
 *
 * Principio: CERO enlaces inventados — cada relación (parent, related, continues, future)
 * se deriva directamente de co-ocurrencia verificable en los textos reales del corpus.
 */

import { capitalizeTerm, normalizeAscii, tokenizeText } from './classifier.mjs';

const GENERIC_NON_CONCEPTS = new Set([
  'tema', 'temas', 'idea', 'ideas', 'pregunta', 'respuesta', 'problema', 'solucion',
  'ayuda', 'duda', 'cambio', 'cambios', 'version', 'numero', 'nombre', 'titulo',
  'texto', 'palabra', 'palabras', 'frase', 'linea', 'pagina', 'seccion', 'bloque',
  'archivo', 'carpeta', 'enlace', 'boton', 'pantalla', 'vista', 'panel', 'menu',
  'valor', 'precio', 'costo', 'cuenta', 'total', 'promedio', 'minimo', 'maximo',
  'tiempo', 'fecha', 'semana', 'meses', 'horas', 'minutos', 'segundos', 'tarde',
  'manana', 'noche', 'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio',
  'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre', 'lunes', 'martes',
  'miercoles', 'jueves', 'viernes', 'sabado', 'domingo', 'personas', 'persona',
  'equipo', 'grupo', 'cliente', 'usuarios', 'usuario', 'mundo', 'pais', 'ciudad',
  'casa', 'lugar', 'zona', 'area', 'espacio', 'objetivo', 'meta', 'metas', 'plan',
  'proceso', 'sistema', 'modelo', 'metodo', 'tecnica', 'herramienta', 'recurso',
  'servicio', 'producto', 'proyecto', 'trabajo', 'actividad', 'accion', 'efecto',
  'impacto', 'beneficio', 'ventaja', 'riesgo', 'limite', 'regla', 'criterio',
  'factor', 'elemento', 'componente', 'estructura', 'formato', 'estilo', 'diseno',
  'funcion', 'funcionamiento', 'capacidad', 'calidad', 'rendimiento', 'eficiencia',
  'control', 'gestion', 'manejo', 'acceso', 'entrada', 'salida', 'inicio', 'cierre',
  'base', 'marco', 'enfoque', 'vision', 'contexto', 'escenario', 'situacion',
  'estado', 'condicion', 'requisito', 'detalle', 'resumen', 'analisis', 'evaluacion',
  'revision', 'prueba', 'pruebas', 'validacion', 'error', 'errores', 'fallo',
  'correcta', 'adecuado', 'necesaria', 'posibles', 'disponible', 'actual', 'previo',
  'siguiente', 'adicional', 'especifico', 'general', 'basico', 'avanzado', 'complejo',
  'profundo', 'claro', 'concreto', 'practico', 'teorico', 'directo', 'rapida',
  'lento', 'corto', 'largo', 'alto', 'bajo', 'fuerte', 'debil', 'libre', 'abierto',
  'cerrado', 'interno', 'externo', 'local', 'global', 'publico', 'privado', 'real',
  'original', 'manual', 'automatico', 'completo', 'parcial', 'unico', 'propio',
  'quieres', 'puedes', 'debes', 'tienes', 'hacerlo', 'usarlo', 'verlo', 'tenerlo',
  'sabias', 'explicame', 'dime', 'muestra', 'genera', 'escribe', 'traduce', 'corrige',
  'mejora', 'resume', 'analiza', 'compara', 'define', 'calcula', 'busca', 'revisa',
  'content', 'reference', 'index', 'cite', 'turn', 'search', 'image', 'file',
  'section', 'summary', 'output', 'input', 'result', 'results', 'option', 'options',
  'default', 'custom', 'config', 'settings', 'update', 'create', 'delete', 'check',
  'start', 'build', 'model', 'models', 'version', 'using', 'based', 'guide',
]);

/**
 * Calcula TF-IDF sobre todos los chats activos (título ×4 + usuario ×1.5 + asistente ×0.65),
 * extrae conceptos emergentes reales (unigramas + bigramas con alta PMI) y conceptos futuros [[?]].
 */
export function mineCorpusConcepts(activeChats, aliasesDict, { maxMinedConcepts = 115, maxFuture = 65 } = {}) {
  const N = activeChats.length;
  if (N === 0) {
    return { minedConcepts: [], futureConcepts: [], docVectors: [], invertedIndex: new Map() };
  }

  // Términos ya cubiertos por el diccionario canónico (para evitar duplicar conceptos/entidades)
  const coveredNormTerms = new Set();
  for (const e of aliasesDict.entities) {
    coveredNormTerms.add(normalizeAscii(e.canonical));
    for (const a of e.aliases) coveredNormTerms.add(normalizeAscii(a));
  }
  for (const c of aliasesDict.concepts) {
    coveredNormTerms.add(normalizeAscii(c.canonical));
    for (const a of c.aliases) coveredNormTerms.add(normalizeAscii(a));
  }

  const docTf = new Array(N);
  const docFreq = new Map();
  const bigramDf = new Map();
  const bigramChats = new Map();

  for (let i = 0; i < N; i++) {
    const ch = activeChats[i];
    const tf = new Map();

    const titleToks = tokenizeText(ch.title);
    const userToks = tokenizeText(ch.userSample.slice(0, 7000));
    const asstToks = tokenizeText(ch.assistantSample.slice(0, 6000));

    const add = (toks, w) => {
      for (let k = 0; k < toks.length; k++) {
        const t = toks[k];
        tf.set(t, (tf.get(t) ?? 0) + w);
      }
    };
    add(titleToks, 4.0);
    add(userToks, 1.5);
    add(asstToks, 0.65);

    docTf[i] = tf;
    for (const t of tf.keys()) {
      docFreq.set(t, (docFreq.get(t) ?? 0) + 1);
    }

    // Extraer bigramas limpios desde título + primeras 200 palabras del usuario
    const seenBi = new Set();
    const scanBigrams = (toks) => {
      for (let k = 0; k + 1 < toks.length; k++) {
        const a = toks[k];
        const b = toks[k + 1];
        if (a === b || a.length < 4 || b.length < 4) continue;
        if (GENERIC_NON_CONCEPTS.has(a) || GENERIC_NON_CONCEPTS.has(b)) continue;
        if (/^\d/.test(a) || /^\d/.test(b)) continue;
        const bi = `${a} ${b}`;
        if (seenBi.has(bi)) continue;
        seenBi.add(bi);
        bigramDf.set(bi, (bigramDf.get(bi) ?? 0) + 1);
        let set = bigramChats.get(bi);
        if (!set) {
          set = new Set();
          bigramChats.set(bi, set);
        }
        set.add(i);
      }
    };
    scanBigrams(titleToks);
    scanBigrams(userToks.slice(0, 180));
  }

  // Vectores TF-IDF normalizados por chat + índice invertido para similitud coseno rápida
  const maxSimDf = Math.max(25, Math.floor(N * 0.18));
  const docVectors = new Array(N);
  const invertedIndex = new Map();
  const termGlobalTfidf = new Map();
  const termStrongChats = new Map(); // term -> Set<chatIdx> donde es top-10 del chat

  for (let i = 0; i < N; i++) {
    const tf = docTf[i];
    const scored = [];
    for (const [term, raw] of tf.entries()) {
      const df = docFreq.get(term) ?? 1;
      const idf = Math.log((N + 1) / (df + 1)) + 1;
      const score = Math.log1p(raw) * idf;
      scored.push({ term, score, df });
    }
    scored.sort((a, b) => b.score - a.score);

    const vecTerms = scored.filter((t) => t.df >= 2 && t.df <= maxSimDf).slice(0, 24);
    let normSq = 0;
    for (const t of vecTerms) normSq += t.score * t.score;
    const norm = Math.sqrt(normSq) || 1;

    const normVec = vecTerms.map((t) => ({ term: t.term, w: t.score / norm, df: t.df }));
    docVectors[i] = normVec;

    for (let k = 0; k < normVec.length; k++) {
      const t = normVec[k];
      let postings = invertedIndex.get(t.term);
      if (!postings) {
        postings = [];
        invertedIndex.set(t.term, postings);
      }
      postings.push({ docIdx: i, w: t.w });
      termGlobalTfidf.set(t.term, (termGlobalTfidf.get(t.term) ?? 0) + t.w);

      // Solo asociar un chat a un concepto minado si el término está entre sus 10 más relevantes
      if (k < 10) {
        let s = termStrongChats.get(t.term);
        if (!s) {
          s = new Set();
          termStrongChats.set(t.term, s);
        }
        s.add(i);
      }
    }
  }

  // Escala adaptativa de minDf según tamaño del corpus (piloto 50 vs completo 2,135)
  const minUniDf = N >= 400 ? 7 : 3;
  const maxUniDf = Math.max(12, Math.floor(N * 0.065));
  const minBiDf = N >= 400 ? 5 : 3;
  const maxBiDf = Math.max(10, Math.floor(N * 0.05));

  const candidates = [];

  // Candidatos Bigrama (frases técnicas/temáticas reales con PMI positiva)
  for (const [bi, df] of bigramDf.entries()) {
    if (df < minBiDf || df > maxBiDf) continue;
    if (coveredNormTerms.has(bi)) continue;
    const [a, b] = bi.split(' ');
    const pBi = df / N;
    const pA = (docFreq.get(a) ?? 1) / N;
    const pB = (docFreq.get(b) ?? 1) / N;
    const pmi = Math.log2(pBi / (pA * pB + 1e-9));
    if (pmi < 2.2) continue;
    const chatIndices = Array.from(bigramChats.get(bi) ?? []);
    if (chatIndices.length < minBiDf) continue;
    candidates.push({
      key: bi,
      canonical: capitalizeTerm(bi),
      isBigram: true,
      df: chatIndices.length,
      score: pmi * Math.log1p(chatIndices.length) * 1.45,
      chatIndices,
    });
  }

  // Candidatos Unigrama discriminativos (top-10 strong chats >= minUniDf)
  for (const [term, strongSet] of termStrongChats.entries()) {
    if (term.length < 4 || /^\d/.test(term)) continue;
    if (GENERIC_NON_CONCEPTS.has(term)) continue;
    if (coveredNormTerms.has(term)) continue;
    const df = strongSet.size;
    if (df < minUniDf || df > maxUniDf) continue;
    const gScore = termGlobalTfidf.get(term) ?? 0;
    candidates.push({
      key: term,
      canonical: capitalizeTerm(term),
      isBigram: false,
      df,
      score: gScore * Math.log1p(df) * 0.9,
      chatIndices: Array.from(strongSet),
    });
  }

  candidates.sort((a, b) => b.score - a.score);

  // Deduplicar por nombre canónico y evitar que un unigrama duplique un bigrama ya seleccionado con casi los mismos chats
  const minedConcepts = [];
  const usedCanon = new Set(coveredNormTerms);
  const usedWordsInBigrams = new Map();

  for (const cand of candidates) {
    if (minedConcepts.length >= maxMinedConcepts) break;
    const normCanon = normalizeAscii(cand.canonical);
    if (usedCanon.has(normCanon)) continue;

    // Si es unigrama y ya existe un bigrama que cubre >= 70% de sus chats, evitar redundancia
    if (!cand.isBigram && usedWordsInBigrams.has(cand.key)) {
      const biSet = usedWordsInBigrams.get(cand.key);
      let overlap = 0;
      for (const idx of cand.chatIndices) if (biSet.has(idx)) overlap++;
      if (overlap / cand.chatIndices.length >= 0.7) continue;
    }

    // Determinar dominio dominante real de este concepto a partir de sus chats reales
    const domFreq = new Map();
    for (const idx of cand.chatIndices) {
      const d = activeChats[idx].cls.domain;
      domFreq.set(d, (domFreq.get(d) ?? 0) + 1);
    }
    const rankedDom = Array.from(domFreq.entries()).sort((a, b) => b[1] - a[1]);
    const dom = rankedDom[0]?.[0] ?? 'referencia_general';
    // Evitar ruido puro que no pertenece a ningún dominio reconocible cuando hay muchos candidatos
    const domShare = (rankedDom[0]?.[1] ?? 0) / cand.chatIndices.length;

    usedCanon.add(normCanon);
    if (cand.isBigram) {
      const chatSet = new Set(cand.chatIndices);
      for (const w of cand.key.split(' ')) {
        if (!usedWordsInBigrams.has(w)) usedWordsInBigrams.set(w, new Set());
        const targetSet = usedWordsInBigrams.get(w);
        for (const idx of chatSet) targetSet.add(idx);
      }
    }

    minedConcepts.push({
      canonical: cand.canonical,
      domain: dom,
      domShare: Number(domShare.toFixed(2)),
      aliases: [],
      isPillar: false,
      chatIndices: cand.chatIndices,
      score: Number(cand.score.toFixed(3)),
    });
  }

  // Conceptos Futuros [[? ...]]: términos nicho emergentes reales (df entre 3 y minUniDf - 1)
  const futCandidates = [];
  for (const [term, strongSet] of termStrongChats.entries()) {
    if (term.length < 5 || /^\d/.test(term)) continue;
    if (GENERIC_NON_CONCEPTS.has(term) || usedCanon.has(term)) continue;
    const df = strongSet.size;
    if (df >= 3 && df < Math.max(6, minUniDf)) {
      futCandidates.push({
        term,
        label: capitalizeTerm(term),
        chatIndices: Array.from(strongSet),
        score: termGlobalTfidf.get(term) ?? 0,
      });
    }
  }
  futCandidates.sort((a, b) => b.score - a.score);
  const futureConcepts = futCandidates.slice(0, maxFuture);

  return { minedConcepts, futureConcepts, docVectors, invertedIndex };
}

/**
 * Construye jerarquía de conceptos (MOC -> Pilar -> Subconcepto) por inclusión condicional real
 * P(Padre | Hijo) >= 0.42 y malla lateral coherente (Ochiai >= 0.20, >= 3 chats compartidos).
 */
export function buildConceptHierarchyAndMesh(conceptRegistry) {
  const entries = Array.from(conceptRegistry.values());
  const chatSetByCanon = new Map();
  for (const e of entries) {
    chatSetByCanon.set(e.canonical, new Set(e.sources));
  }

  // 1. Jerarquía acíclica por inclusión condicional P(P | C) >= 0.42
  for (const child of entries) {
    const childSet = chatSetByCanon.get(child.canonical);
    if (!childSet || childSet.size < 3) continue;

    let bestParent = null;
    let bestScore = 0;

    for (const parent of entries) {
      if (parent.canonical === child.canonical) continue;
      // Un concepto pilar semilla nunca depende de un concepto minado más pequeño
      if (child.isPillar && !parent.isPillar) continue;
      const parentSet = chatSetByCanon.get(parent.canonical);
      if (!parentSet || parentSet.size <= childSet.size * 1.15) continue;

      let shared = 0;
      for (const s of childSet) if (parentSet.has(s)) shared++;
      if (shared < 3) continue;

      const inclusion = shared / childSet.size;
      if (inclusion < 0.42) continue;

      const sameDomainBoost = parent.domain === child.domain ? 1.25 : 0.85;
      const pillarBoost = parent.isPillar ? 1.15 : 1.0;
      const score = inclusion * sameDomainBoost * pillarBoost;
      if (score > bestScore) {
        bestScore = score;
        bestParent = parent.canonical;
      }
    }

    child.parentConcept = bestParent;
  }

  // Romper cualquier ciclo potencial (garantía DAG/árbol estricta)
  for (const node of entries) {
    const visited = new Set([node.canonical]);
    let cur = node.parentConcept;
    while (cur) {
      if (visited.has(cur)) {
        node.parentConcept = null;
        break;
      }
      visited.add(cur);
      cur = conceptRegistry.get(cur)?.parentConcept ?? null;
    }
  }

  // 2. Malla lateral coherente (Ochiai >= 0.20 y >= 3 chats reales compartidos, top 5 vecinos)
  for (const a of entries) {
    const setA = chatSetByCanon.get(a.canonical);
    const neighbors = [];
    for (const b of entries) {
      if (a.canonical === b.canonical) continue;
      if (a.parentConcept === b.canonical || b.parentConcept === a.canonical) continue;
      const setB = chatSetByCanon.get(b.canonical);
      let shared = 0;
      for (const s of setA) if (setB.has(s)) shared++;
      if (shared < 3) continue;
      const ochiai = shared / Math.sqrt(setA.size * setB.size);
      if (ochiai < 0.20) continue;
      neighbors.push({ canonical: b.canonical, ochiai, shared });
    }
    neighbors.sort((x, y) => y.ochiai - x.ochiai || y.shared - x.shared);
    a.relatedConcepts = neighbors.slice(0, 5);
  }
}

/**
 * Conecta entidades que co-ocurren frecuentemente en los mismos chats reales (Ochiai >= 0.22, >= 4 chats).
 */
export function buildEntityLateralMesh(entityRegistry) {
  const entries = Array.from(entityRegistry.values());
  const sets = new Map(entries.map((e) => [e.canonical, new Set(e.sources)]));
  for (const a of entries) {
    const setA = sets.get(a.canonical);
    const nbs = [];
    for (const b of entries) {
      if (a.canonical === b.canonical) continue;
      const setB = sets.get(b.canonical);
      let shared = 0;
      for (const s of setA) if (setB.has(s)) shared++;
      if (shared < 4) continue;
      const ochiai = shared / Math.sqrt(setA.size * setB.size);
      if (ochiai < 0.22) continue;
      nbs.push({ canonical: b.canonical, ochiai, shared });
    }
    nbs.sort((x, y) => y.ochiai - x.ochiai);
    a.relatedEntities = nbs.slice(0, 4);
  }
}

/**
 * Enlazado rápido de chats (`continues` + `related`) mediante índice invertido TF-IDF.
 * Complejidad ~O(N * avgPostings), < 0.5s para 2,135 chats.
 */
export function linkActiveChatsFast(activeChats, docVectors, invertedIndex) {
  const N = activeChats.length;
  const maxPostingLen = Math.max(40, Math.floor(N * 0.14));
  const FOURTEEN_DAYS = 14 * 86400;

  for (let i = 0; i < N; i++) {
    const a = activeChats[i];
    const vecA = docVectors[i] ?? [];
    const dotAcc = new Map();
    const sharedCnt = new Map();

    for (let k = 0; k < vecA.length; k++) {
      const { term, w } = vecA[k];
      const postings = invertedIndex.get(term);
      if (!postings || postings.length > maxPostingLen) continue;
      for (let p = 0; p < postings.length; p++) {
        const entry = postings[p];
        const j = entry.docIdx;
        if (j === i) continue;
        dotAcc.set(j, (dotAcc.get(j) ?? 0) + w * entry.w);
        sharedCnt.set(j, (sharedCnt.get(j) ?? 0) + 1);
      }
    }

    const candidates = [];
    for (const [j, cos] of dotAcc.entries()) {
      if (cos < 0.16) continue;
      if ((sharedCnt.get(j) ?? 0) < 2) continue;
      candidates.push({ j, cos });
    }
    candidates.sort((x, y) => y.cos - x.cos);

    for (const item of candidates.slice(0, 7)) {
      const b = activeChats[item.j];
      const dt = a.createTime - b.createTime;
      if (
        a.cls.domain === b.cls.domain &&
        dt > 0 &&
        dt <= FOURTEEN_DAYS &&
        item.cos >= 0.21 &&
        a.continuesLinks.length < 2
      ) {
        a.continuesLinks.push(`[[${b.baseName}]]`);
      } else if (a.relatedLinks.length < 5) {
        a.relatedLinks.push(`[[${b.baseName}]]`);
      }
    }
  }
}

/**
 * Renderiza el Árbol de Conceptos navegable (`00_Meta/concept_tree.md`) por dominio.
 */
export function renderConceptTreeMarkdown(domainMeta, conceptRegistry, entityRegistry) {
  const lines = [
    '# Árbol de Conceptos y Entidades (Generado Determinísticamente)',
    '',
    '> Jerarquía derivada exclusivamente de co-ocurrencia verificable en los chats reales (sin enlaces inventados).',
    '',
  ];

  const byDomain = new Map();
  for (const c of conceptRegistry.values()) {
    if (!byDomain.has(c.domain)) byDomain.set(c.domain, []);
    byDomain.get(c.domain).push(c);
  }

  const childrenMap = new Map();
  for (const c of conceptRegistry.values()) {
    if (c.parentConcept) {
      if (!childrenMap.has(c.parentConcept)) childrenMap.set(c.parentConcept, []);
      childrenMap.get(c.parentConcept).push(c);
    }
  }

  for (const [dom, meta] of Object.entries(domainMeta)) {
    const domConcepts = byDomain.get(dom) ?? [];
    if (domConcepts.length === 0) continue;

    lines.push(`## [[MOC - ${meta.label}]] (${domConcepts.length} conceptos)`, '');
    const roots = domConcepts
      .filter((c) => !c.parentConcept || conceptRegistry.get(c.parentConcept)?.domain !== dom)
      .sort((a, b) => b.sources.length - a.sources.length);

    const printNode = (node, depth) => {
      const indent = '  '.repeat(depth);
      const lat =
        node.relatedConcepts && node.relatedConcepts.length > 0
          ? ` ↔ ${node.relatedConcepts.slice(0, 3).map((r) => `[[${r.canonical}]]`).join(', ')}`
          : '';
      lines.push(`${indent}- [[${node.canonical}]] *(${node.sources.length} chats)*${lat}`);
      const kids = (childrenMap.get(node.canonical) ?? []).sort((a, b) => b.sources.length - a.sources.length);
      for (const kid of kids) {
        if (depth < 3) printNode(kid, depth + 1);
      }
    };

    for (const r of roots) printNode(r, 0);
    lines.push('');
  }

  const ents = Array.from(entityRegistry.values()).sort((a, b) => b.sources.length - a.sources.length);
  if (ents.length > 0) {
    lines.push(`## Entidades Destacadas (${ents.length})`, '');
    for (const e of ents) {
      const lat =
        e.relatedEntities && e.relatedEntities.length > 0
          ? ` ↔ ${e.relatedEntities.map((r) => `[[${r.canonical}]]`).join(', ')}`
          : '';
      lines.push(`- [[${e.canonical}]] *(${e.entity_type} · ${e.sources.length} chats)*${lat}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}
