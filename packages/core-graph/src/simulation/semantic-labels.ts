/**
 * Etiquetado semántico de comunidades Leiden (Fase 3A).
 *
 * Motor 100% genérico: deriva el nombre visible de cada campo L1..Lk a partir de
 * los concepts (peso mayor) y de las etiquetas semánticas (tags) de sus nodos,
 * usando TF-IDF a nivel de comunidad. Los metadatos estructurales (clase, registro,
 * formato, estado, temporalidad, tono, voz, escala) y los cubos genéricos se filtran.
 * Solo cuando una comunidad no tiene ningún término semántico se recurre al
 * registro / clase / dominio normalizado.
 *
 * Las variantes con y sin diacríticos se agrupan bajo una clave plegada y se
 * muestran con la forma acentuada original (si existe) o mediante un mapa de
 * acentuación española reutilizable.
 */

export interface ClusterLabelNode {
  domain?: string;
  label: string;
  degree: number;
  tags?: readonly string[];
  concepts?: readonly string[];
  registro?: string;
  ontologyClass?: string;
}

export interface SemanticClusterLabelOptions {
  /** Máximo de caracteres del texto tras "L<n> · " (por defecto 28). */
  maxChars?: number;
}

/** Pliega diacríticos, separadores y mayúsculas para agrupar variantes. */
export function foldDiacritics(value: string): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[_\-/]+/g, ' ')
    .replace(/[^\p{L}\p{N} ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Mapa de acentuación española (clave plegada -> forma correcta).
 * Solo palabras cuya forma acentuada es inequívoca.
 */
export const SPANISH_ACCENT_MAP: Readonly<Record<string, string>> = {
  academico: 'académico',
  academica: 'académica',
  academicos: 'académicos',
  academicas: 'académicas',
  analisis: 'análisis',
  anatomia: 'anatomía',
  antropologia: 'antropología',
  armonia: 'armonía',
  astronomia: 'astronomía',
  autonomia: 'autonomía',
  biologia: 'biología',
  biotecnologia: 'biotecnología',
  cancion: 'canción',
  cirugia: 'cirugía',
  clinica: 'clínica',
  clinico: 'clínico',
  codigo: 'código',
  codigos: 'códigos',
  computacion: 'computación',
  comunicacion: 'comunicación',
  conversacion: 'conversación',
  corazon: 'corazón',
  cosmologia: 'cosmología',
  credito: 'crédito',
  critica: 'crítica',
  critico: 'crítico',
  cronica: 'crónica',
  decision: 'decisión',
  depresion: 'depresión',
  diagnostico: 'diagnóstico',
  dialogo: 'diálogo',
  dinamica: 'dinámica',
  dinamico: 'dinámico',
  diseno: 'diseño',
  ecologia: 'ecología',
  economia: 'economía',
  economico: 'económico',
  educacion: 'educación',
  electronica: 'electrónica',
  emocion: 'emoción',
  energia: 'energía',
  epistemologia: 'epistemología',
  escenica: 'escénica',
  escenico: 'escénico',
  estetica: 'estética',
  estetico: 'estético',
  etica: 'ética',
  etico: 'ético',
  evaluacion: 'evaluación',
  evolucion: 'evolución',
  fantastico: 'fantástico',
  farmacologia: 'farmacología',
  ficcion: 'ficción',
  filosofia: 'filosofía',
  filosofico: 'filosófico',
  fisica: 'física',
  fisico: 'físico',
  fisiologia: 'fisiología',
  fotografia: 'fotografía',
  genetica: 'genética',
  geografia: 'geografía',
  geopolitica: 'geopolítica',
  gestion: 'gestión',
  grafico: 'gráfico',
  habito: 'hábito',
  habitos: 'hábitos',
  hipotesis: 'hipótesis',
  informatica: 'informática',
  ingenieria: 'ingeniería',
  investigacion: 'investigación',
  linguistica: 'lingüística',
  lirica: 'lírica',
  lirico: 'lírico',
  logica: 'lógica',
  logico: 'lógico',
  matematica: 'matemática',
  matematicas: 'matemáticas',
  mecanica: 'mecánica',
  meditacion: 'meditación',
  melancolico: 'melancólico',
  memoria: 'memoria',
  metafisica: 'metafísica',
  metodo: 'método',
  metodologia: 'metodología',
  mitologia: 'mitología',
  musica: 'música',
  narracion: 'narración',
  neurologia: 'neurología',
  nutricion: 'nutrición',
  onirico: 'onírico',
  ontologia: 'ontología',
  optica: 'óptica',
  pedagogia: 'pedagogía',
  percepcion: 'percepción',
  poesia: 'poesía',
  poetica: 'poética',
  politica: 'política',
  politico: 'político',
  practica: 'práctica',
  practico: 'práctico',
  programacion: 'programación',
  psicologico: 'psicológico',
  psicologia: 'psicología',
  psiquiatria: 'psiquiatría',
  quimica: 'química',
  razon: 'razón',
  redencion: 'redención',
  reflexion: 'reflexión',
  relacion: 'relación',
  religion: 'religión',
  retorica: 'retórica',
  robotica: 'robótica',
  semantica: 'semántica',
  simbolico: 'simbólico',
  simbolica: 'simbólica',
  simbolo: 'símbolo',
  simbolos: 'símbolos',
  sintesis: 'síntesis',
  sociologia: 'sociología',
  sueno: 'sueño',
  suenos: 'sueños',
  tecnologia: 'tecnología',
  tecnologico: 'tecnológico',
  teologia: 'teología',
  teoria: 'teoría',
  teorico: 'teórico',
  vinculo: 'vínculo',
  vinculos: 'vínculos',
};

const LOWERCASE_CONNECTORS = new Set([
  'y', 'e', 'o', 'u', 'de', 'del', 'la', 'las', 'el', 'los', 'en', 'a', 'al', 'con', 'por', 'para', 'sin', 'sobre',
]);

function hasDiacritic(word: string): boolean {
  return /[\u0300-\u036f]/.test(word.normalize('NFD'));
}

function capitalize(word: string): string {
  if (!word) return word;
  return word.charAt(0).toLocaleUpperCase('es') + word.slice(1);
}

/**
 * Devuelve la forma visible de un término: conserva diacríticos originales si los
 * trae, aplica el mapa de acentuación al resto y capitaliza (conectores en minúscula).
 */
export function restoreSpanishAccents(value: string): string {
  const cleaned = String(value ?? '')
    .replace(/[_\-/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  const words = cleaned.split(' ');
  return words
    .map((word, i) => {
      const lower = word.toLocaleLowerCase('es');
      const folded = foldDiacritics(lower);
      let out = lower;
      if (!hasDiacritic(lower) && SPANISH_ACCENT_MAP[folded]) {
        out = SPANISH_ACCENT_MAP[folded]!;
      }
      if (i > 0 && LOWERCASE_CONNECTORS.has(folded)) return out;
      return capitalize(out);
    })
    .join(' ');
}

/** Prefijos de metadatos estructurales / no temáticos (con ":" o "/"). */
const STRUCTURAL_PREFIXES = new Set([
  'class', 'clase', 'tipo', 'type', 'origen', 'origin', 'anio', 'ano', 'year', 'fecha', 'date',
  'estado', 'status', 'registro', 'reg', 'fuente', 'source', 'fmt', 'formato', 'format',
  'temporal', 'escala', 'scale', 'voz', 'voice', 'tono', 'tone', 'id', 'path', 'ruta',
]);

/** Prefijos temáticos conocidos y su peso relativo. */
const SEMANTIC_PREFIX_WEIGHT: Record<string, number> = {
  tema: 1.0,
  topic: 1.0,
  dom: 0.9,
  dominio: 0.9,
  domain: 0.9,
  motivo: 0.7,
  concepto: 1.2,
  concept: 1.2,
};

/** Cubos genéricos que no describen un tema. */
const GENERIC_TERMS = new Set([
  'conversacion', 'conversaciones', 'nota', 'notas', 'nota personal', 'notas personales', 'escrito', 'escritos',
  'chat', 'chats', 'chatgpt', 'documento', 'documentos', 'sin etiqueta', 'sin fecha', 'estructural',
  'curado', 'variante filtrada', 'general', 'referencia', 'referencia general', 'raiz', 'futuros', 'tag',
  'personal', 'meta', 'prosa', 'consulta', 'comparativa', 'analisis', 'plan', 'resumen', 'indice',
  'primera persona', 'segunda persona', 'impersonal', 'dialogo', 'breve', 'corta', 'media', 'larga',
  'moc', 'concepto', 'entidad', 'proyecto', 'sintesis', 'source', 'concept', 'entity', 'project', 'synthesis',
]);

const CONCEPT_WEIGHT = 3.0;

interface TermInfo {
  key: string;
  display: string;
  displayScore: number;
}

interface TermHit {
  key: string;
  weight: number;
}

function isYear(folded: string): boolean {
  return /^(19|20)\d{2}$/.test(folded);
}

function isGeneric(folded: string): boolean {
  return !folded || GENERIC_TERMS.has(folded) || isYear(folded) || folded.length < 3;
}

function stripWikilink(raw: string): string {
  const m = raw.match(/\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|([^\]]+))?\]\]/);
  if (m) return (m[2] ?? m[1] ?? '').trim();
  return raw.replace(/^#/, '').trim();
}

function displayQuality(raw: string): number {
  let q = 0;
  if (hasDiacritic(raw)) q += 2;
  if (/\p{Lu}/u.test(raw)) q += 1;
  return q;
}

function registerTerm(vocab: Map<string, TermInfo>, key: string, rawDisplay: string): void {
  const quality = displayQuality(rawDisplay);
  const prev = vocab.get(key);
  if (!prev || quality > prev.displayScore) {
    vocab.set(key, { key, display: rawDisplay, displayScore: quality });
  }
}

/** Extrae términos semánticos de un nodo con su peso de fuente. */
function collectNodeTerms(node: ClusterLabelNode, vocab: Map<string, TermInfo>): TermHit[] {
  const hits = new Map<string, number>();
  const add = (key: string, weight: number, rawDisplay: string): void => {
    if (isGeneric(key)) return;
    hits.set(key, Math.max(hits.get(key) ?? 0, weight));
    registerTerm(vocab, key, rawDisplay);
  };

  for (const raw of node.concepts ?? []) {
    const text = stripWikilink(String(raw ?? ''));
    const key = foldDiacritics(text);
    if (!key || isGeneric(key)) continue;
    add(key, CONCEPT_WEIGHT, text);
  }

  for (const rawTag of node.tags ?? []) {
    const text = stripWikilink(String(rawTag ?? ''));
    if (!text) continue;
    const m = text.match(/^([\p{L}\p{N}_-]+)\s*[:/]\s*(.+)$/u);
    if (m) {
      const prefix = foldDiacritics(m[1]!);
      const value = m[2]!.trim();
      if (STRUCTURAL_PREFIXES.has(prefix)) continue;
      const w = SEMANTIC_PREFIX_WEIGHT[prefix];
      if (w === undefined) continue; // prefijo desconocido: tratar como metadato
      const key = foldDiacritics(value);
      add(key, w, value);
    } else {
      const key = foldDiacritics(text);
      // Frases libres sin prefijo (p. ej. tema principal) pesan como tema; palabras sueltas menos.
      add(key, key.includes(' ') ? 1.0 : 0.45, text);
    }
  }

  return Array.from(hits, ([key, weight]) => ({ key, weight }));
}

function fallbackTerm(node: ClusterLabelNode, vocab: Map<string, TermInfo>): string | null {
  const candidates = [node.registro, node.ontologyClass, node.domain];
  for (const c of candidates) {
    const text = String(c ?? '').trim();
    if (!text) continue;
    const key = foldDiacritics(text);
    if (!key || key === 'raiz' || key === 'futuros' || key === 'referencia general') continue;
    registerTerm(vocab, key, text);
    return key;
  }
  return null;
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
};

interface RankedTerm {
  key: string;
  score: number;
}

function displayOf(vocab: Map<string, TermInfo>, key: string): string {
  const pretty = DOMAIN_PRETTY_LABELS[key.replace(/ /g, '_')];
  if (pretty) return pretty;
  const info = vocab.get(key);
  return restoreSpanishAccents(info?.display ?? key);
}

function shortenToFit(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const words = text.split(' ');
  let out = '';
  for (const w of words) {
    const next = out ? out + ' ' + w : w;
    if (next.length > maxChars - 1) break;
    out = next;
  }
  while (out && LOWERCASE_CONNECTORS.has(foldDiacritics(out.split(' ').pop() ?? ''))) {
    out = out.split(' ').slice(0, -1).join(' ');
  }
  if (!out) out = text.slice(0, Math.max(1, maxChars - 1));
  return out;
}

function joinWithin(a: string, b: string, maxChars: number): string | null {
  const candidates = [a + ' y ' + b, a + ' · ' + b];
  for (const c of candidates) if (c.length <= maxChars) return c;
  return null;
}

/**
 * Calcula las etiquetas "L<n> · <tema>" de todas las comunidades a la vez,
 * garantizando (cuando los términos secundarios lo permiten) que no haya dos
 * comunidades con el mismo texto.
 */
export function computeSemanticClusterLabels(
  nodes: ReadonlyArray<ClusterLabelNode>,
  clusterIds: ArrayLike<number>,
  clusterCount: number,
  options: SemanticClusterLabelOptions = {},
): string[] {
  const maxChars = options.maxChars ?? 28;
  const vocab = new Map<string, TermInfo>();
  const count = Math.max(0, clusterCount | 0);

  const tf: Array<Map<string, number>> = Array.from({ length: count }, () => new Map<string, number>());
  const size = new Float64Array(count);
  const fallbackTf: Array<Map<string, number>> = Array.from({ length: count }, () => new Map<string, number>());

  for (let i = 0; i < nodes.length; i++) {
    const c = clusterIds[i] ?? -1;
    if (c < 0 || c >= count) continue;
    const node = nodes[i];
    if (!node) continue;
    size[c] = size[c]! + 1;
    const semantic = collectNodeTerms(node, vocab);
    const bucket = tf[c]!;
    for (const hit of semantic) bucket.set(hit.key, (bucket.get(hit.key) ?? 0) + hit.weight);
    if (semantic.length === 0) {
      const fb = fallbackTerm(node, vocab);
      if (fb) fallbackTf[c]!.set(fb, (fallbackTf[c]!.get(fb) ?? 0) + 1);
    }
  }

  const df = new Map<string, number>();
  for (const bucket of tf) for (const key of bucket.keys()) df.set(key, (df.get(key) ?? 0) + 1);

  const ranked: RankedTerm[][] = [];
  for (let c = 0; c < count; c++) {
    const list: RankedTerm[] = [];
    const bucket = tf[c]!;
    const n = Math.max(1, size[c]!);
    bucket.forEach((w, key) => {
      const idf = Math.log((1 + count) / (1 + (df.get(key) ?? 0))) + 1;
      const coverage = Math.sqrt(Math.min(1, w / n));
      list.push({ key, score: (w / n) * idf * coverage });
    });
    list.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
    if (list.length === 0) {
      const fb: RankedTerm[] = [];
      fallbackTf[c]!.forEach((v, key) => fb.push({ key, score: v }));
      fb.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
      ranked.push(fb);
    } else {
      ranked.push(list);
    }
  }

  const texts: string[] = [];
  for (let c = 0; c < count; c++) {
    const list = ranked[c]!;
    if (list.length === 0) {
      texts.push('');
      continue;
    }
    texts.push(shortenToFit(displayOf(vocab, list[0]!.key), maxChars));
  }

  const weightIn = (c: number, key: string): number => tf[c]!.get(key) ?? fallbackTf[c]!.get(key) ?? 0;

  for (let pass = 0; pass < 3; pass++) {
    const groups = new Map<string, number[]>();
    texts.forEach((t, c) => {
      if (!t) return;
      const k = foldDiacritics(t);
      groups.set(k, [...(groups.get(k) ?? []), c]);
    });
    let changed = false;
    groups.forEach((members) => {
      if (members.length < 2) return;
      for (const c of members) {
        const list = ranked[c]!;
        const base = texts[c]!;
        const others = members.filter((m) => m !== c);
        let replacement: string | null = null;
        for (let j = 1; j < Math.min(list.length, 8) && !replacement; j++) {
          const cand = list[j]!;
          const mine = weightIn(c, cand.key);
          const distinctive = others.some((o) => weightIn(o, cand.key) < mine * 0.6);
          if (!distinctive) continue;
          const candText = displayOf(vocab, cand.key);
          if (foldDiacritics(candText) === foldDiacritics(base)) continue;
          replacement = joinWithin(base, candText, maxChars);
          if (!replacement) {
            const solo = shortenToFit(candText, maxChars);
            const soloKey = foldDiacritics(solo);
            const collides = texts.some((t, idx) => idx !== c && foldDiacritics(t) === soloKey);
            if (!collides) replacement = solo;
          }
        }
        if (replacement) {
          texts[c] = replacement;
          changed = true;
        }
      }
    });
    if (!changed) break;
  }

  return texts.map((t, c) => (t ? 'L' + (c + 1) + ' · ' + t : 'Campo L' + (c + 1)));
}
