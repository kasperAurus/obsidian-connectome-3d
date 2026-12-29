/**
 * Ontología v2 agnóstica (sin Obsidian ni Node).
 */

export const ONTOLOGY_SCHEMA_VERSION = 2;

export const ONTOLOGY_CLASSES = [
  'moc',
  'concept',
  'entity',
  'project',
  'synthesis',
  'escrito',
  'source',
] as const;

export type OntologyClass = (typeof ONTOLOGY_CLASSES)[number];

export const CLASS_INDEX: Record<OntologyClass, number> = {
  moc: 0,
  concept: 1,
  entity: 2,
  project: 3,
  synthesis: 4,
  escrito: 5,
  source: 6,
};

export const CLASS_PALETTE: Record<OntologyClass, string> = {
  moc: '#FACC15',
  concept: '#38BDF8',
  entity: '#A855F7',
  project: '#F97316',
  synthesis: '#2DD4BF',
  escrito: '#F43F5E',
  source: '#94A3B8',
};

export const REGISTROS = [
  'ficcion_escenica',
  'poesia',
  'prosa_reflexiva',
  'nota_personal',
  'academico',
  'conversacion',
] as const;

export type Registro = (typeof REGISTROS)[number];

export const TYPED_PREDICATES = [
  'parent',
  'concepts',
  'entities',
  'project',
  'related',
  'sources',
  'continues',
  'contradicts',
] as const;

export type TypedPredicate = (typeof TYPED_PREDICATES)[number];

export interface TypedLink {
  predicate: TypedPredicate;
  targetId: string;
  targetLabel: string;
}

export function canonicalizeClass(raw: unknown): OntologyClass | undefined {
  const v = String(raw ?? '')
    .trim()
    .toLowerCase();
  if ((ONTOLOGY_CLASSES as readonly string[]).includes(v)) return v as OntologyClass;
  if (v === 'source_chat' || v === 'conversacion' || v === 'fuente') return 'source';
  if (v === 'moc-clase' || v === 'moc_clase') return 'moc';
  if (v === 'concepto-hub' || v === 'concepto_hub') return 'concept';
  return undefined;
}

export function classIndexOf(raw: unknown): number {
  const cls = canonicalizeClass(raw);
  return cls ? CLASS_INDEX[cls] : 7;
}

export function extractWikilinkTarget(raw: unknown): string | null {
  const m = String(raw ?? '').match(/\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/);
  if (m?.[1]) return m[1].trim();
  const s = String(raw ?? '').trim();
  return s || null;
}

export function parseTypedPredicates(frontmatter: Record<string, unknown> | null | undefined): Record<TypedPredicate, string[]> {
  const out = {
    parent: [] as string[],
    concepts: [] as string[],
    entities: [] as string[],
    project: [] as string[],
    related: [] as string[],
    sources: [] as string[],
    continues: [] as string[],
    contradicts: [] as string[],
  };
  if (!frontmatter) return out;
  for (const pred of TYPED_PREDICATES) {
    const raw = frontmatter[pred];
    const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
    for (const item of list) {
      const tgt = extractWikilinkTarget(item);
      if (tgt) out[pred].push(tgt);
    }
  }
  return out;
}
