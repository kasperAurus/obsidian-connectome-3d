/**
 * Ontología unificada v2 — constantes canónicas del monorepo.
 * 7 clases, 8 predicados tipados, taxonomía cerrada de tags.
 */

export const SCHEMA_VERSION = 2;

export const ONTOLOGY_CLASSES = Object.freeze([
  'moc',
  'concept',
  'entity',
  'project',
  'synthesis',
  'escrito',
  'source',
]);

export const CLASS_SET = new Set(ONTOLOGY_CLASSES);

export const CLASS_INDEX = Object.freeze({
  moc: 0,
  concept: 1,
  entity: 2,
  project: 3,
  synthesis: 4,
  escrito: 5,
  source: 6,
});

export const CLASS_FOLDERS = Object.freeze({
  moc: '10_MOCs',
  concept: '20_Conceptos',
  entity: '30_Entidades',
  project: '40_Proyectos',
  synthesis: '50_Sintesis',
  escrito: '60_Escritos',
  source: '90_Fuentes',
});

export const FOLDER_CLASS = Object.freeze({
  '10_MOCs': 'moc',
  '20_Conceptos': 'concept',
  '30_Entidades': 'entity',
  '40_Proyectos': 'project',
  '50_Sintesis': 'synthesis',
  '60_Escritos': 'escrito',
  '90_Fuentes': 'source',
});

export const REGISTROS = Object.freeze([
  'ficcion_escenica',
  'poesia',
  'prosa_reflexiva',
  'nota_personal',
  'academico',
  'conversacion',
]);

export const REGISTRO_SET = new Set(REGISTROS);

export const TYPED_PREDICATES = Object.freeze([
  'parent',
  'concepts',
  'entities',
  'project',
  'related',
  'sources',
  'continues',
  'contradicts',
]);

export const PREDICATE_SET = new Set(TYPED_PREDICATES);

export const TAG_REGEX = /^(dom|fmt|reg|estado)\/[a-z0-9_]+$/;

export const ID_PREFIX = Object.freeze({
  moc: 'moc',
  concept: 'con',
  entity: 'ent',
  project: 'prj',
  synthesis: 'syn',
  escrito: 'esc',
  source: 'src',
});

/** Mapea clases legacy v1 / neurona.v1 hacia v2. */
export function canonicalizeClass(raw) {
  const v = String(raw ?? '').trim().toLowerCase();
  if (CLASS_SET.has(v)) return v;
  if (v === 'source_chat' || v === 'conversacion' || v === 'fuente') return 'source';
  if (v === 'moc-clase' || v === 'moc_clase') return 'moc';
  if (v === 'concepto-hub' || v === 'concepto_hub') return 'concept';
  return v;
}

export function classIndexOf(cls) {
  const c = canonicalizeClass(cls);
  return CLASS_INDEX[c] ?? 7;
}
