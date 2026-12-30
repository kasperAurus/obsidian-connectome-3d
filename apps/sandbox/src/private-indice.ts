import {
  EdgeKindFlag,
  fillEdgeRelTypes,
  type GraphDataset,
  type GraphEdge,
  type GraphNode,
} from '@core-graph';
import { parseJsonGraphDataset } from './corpus';

/**
 * Adaptador local para un `indice-maestro.json` del conectoma (schema `connectome-v2.x`):
 *
 * ```
 * { schema, nodes: [{ id, fname, path, class, title, registro, subtipo, tema_principal,
 *                     tags, concepts, palabras_clave, palabras | words }],
 *   edges: [{ source, target, predicate | type, weight? }] }
 * ```
 *
 * Los extremos de arista pueden referirse a `id`, `fname`, `path` o al nombre de archivo sin `.md`.
 * Cada nodo muestra su `title`/`titulo` limpio y conserva el `id` de registro en `registryId`.
 * Todo ocurre en memoria del navegador: nada se sube a ningún servidor.
 */

interface IndiceNode {
  id?: string | number;
  fname?: string;
  path?: string;
  title?: string;
  titulo?: string;
  label?: string;
  class?: string;
  registro?: string;
  subtipo?: string;
  tema_principal?: string;
  tags?: unknown;
  concepts?: unknown;
  palabras_clave?: unknown;
  palabras?: number;
  words?: number;
  word_count?: number;
  fecha_creacion?: string;
  [key: string]: unknown;
}

interface IndiceEdge {
  source?: unknown;
  target?: unknown;
  from?: unknown;
  to?: unknown;
  predicate?: string;
  type?: string;
  weight?: number;
}

interface IndiceMaestro {
  schema?: string;
  generated_at?: string;
  nodes?: IndiceNode[];
  edges?: IndiceEdge[];
  links?: IndiceEdge[];
}

function clean(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value !== 'string') return null;
  const t = value.trim();
  return t.length > 0 ? t : null;
}

function stripMd(value: string): string {
  return value.replace(/\.md$/i, '');
}

function baseName(value: string): string {
  const parts = value.split('/');
  return stripMd(parts[parts.length - 1] ?? value);
}

function endpointKey(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string') return clean(value);
  if (value && typeof value === 'object') {
    const o = value as { id?: unknown; fname?: unknown };
    return clean(o.id) ?? clean(o.fname);
  }
  return null;
}

function stringList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((v) => clean(v)).filter((v): v is string => v !== null);
  }
  const single = clean(value);
  return single ? [single] : [];
}

/** Detecta si un JSON ya parseado tiene forma de `indice-maestro.json` del conectoma. */
export function isIndiceMaestro(parsed: unknown): boolean {
  if (!parsed || typeof parsed !== 'object') return false;
  const p = parsed as IndiceMaestro;
  if (!Array.isArray(p.nodes) || p.nodes.length === 0) return false;
  if (typeof p.schema === 'string' && p.schema.toLowerCase().startsWith('connectome')) return true;
  const edges = Array.isArray(p.edges) ? p.edges : Array.isArray(p.links) ? p.links : [];
  const nodeLooksIndexed = p.nodes.some(
    (n) => n && typeof n === 'object' && (typeof n.fname === 'string' || typeof n.title === 'string' || typeof n.titulo === 'string'),
  );
  const edgeLooksTyped = edges.some((e) => e && typeof e === 'object' && (typeof e.predicate === 'string' || typeof e.type === 'string'));
  return nodeLooksIndexed && edgeLooksTyped;
}

/** Convierte un `indice-maestro.json` (objeto o texto) en `GraphDataset`. */
export function indiceMaestroToGraphDataset(input: unknown, fileName = 'indice-maestro.json'): GraphDataset {
  const parsed = (typeof input === 'string' ? JSON.parse(input) : input) as IndiceMaestro;
  if (!parsed || !Array.isArray(parsed.nodes) || parsed.nodes.length === 0) {
    throw new Error('El índice debe contener un arreglo no vacío "nodes".');
  }
  const rawNodes = parsed.nodes;
  const rawEdges = Array.isArray(parsed.edges) ? parsed.edges : Array.isArray(parsed.links) ? parsed.links : [];

  // Claves de búsqueda de extremos -> índice de nodo (id tiene prioridad, luego fname/path).
  const keyToIndex = new Map<string, number>();
  const register = (key: string | null, idx: number, override = false): void => {
    if (!key) return;
    if (override || !keyToIndex.has(key)) keyToIndex.set(key, idx);
  };

  const normalizedNodes: Array<Record<string, unknown>> = [];
  const registryIds: string[] = [];
  const meta: Array<{ registro?: string; subtipo?: string; words?: number; concepts?: string[] }> = [];

  for (let i = 0; i < rawNodes.length; i++) {
    const rn = rawNodes[i] ?? {};
    const registryId = clean(rn.id) ?? clean(rn.fname) ?? `n-${i}`;
    const label = clean(rn.titulo) ?? clean(rn.title) ?? clean(rn.label) ?? registryId;
    const tags = stringList(rn.tags);
    const keywords = stringList(rn.palabras_clave);
    const temaTag = clean(rn.tema_principal);
    const mergedTags = Array.from(new Set([...tags, ...keywords, ...(temaTag ? [temaTag] : [])]));
    const concepts = stringList(rn.concepts);
    const words = [rn.palabras, rn.words, rn.word_count].find((w) => typeof w === 'number' && Number.isFinite(w));
    registryIds.push(registryId);
    const m: { registro?: string; subtipo?: string; words?: number; concepts?: string[] } = {};
    const registro = clean(rn.registro);
    const subtipo = clean(rn.subtipo);
    if (registro) m.registro = registro;
    if (subtipo) m.subtipo = subtipo;
    if (concepts.length > 0) m.concepts = concepts;
    if (typeof words === 'number') m.words = words;
    meta.push(m);
    normalizedNodes.push({
      id: registryId,
      label,
      class: clean(rn.class) ?? undefined,
      tags: mergedTags,
      domain: registro ?? undefined,
    });
  }

  rawNodes.forEach((rn, i) => register(clean(rn?.id), i, true));
  rawNodes.forEach((rn, i) => {
    register(clean(rn?.fname), i);
    register(clean(rn?.fname) ? stripMd(clean(rn?.fname)!) : null, i);
    const path = clean(rn?.path);
    if (path) {
      register(path, i);
      register(stripMd(path), i);
      register(baseName(path), i);
    }
  });

  const lookup = (value: unknown): number | undefined => {
    const key = endpointKey(value);
    if (!key) return undefined;
    return keyToIndex.get(key) ?? keyToIndex.get(stripMd(key)) ?? keyToIndex.get(baseName(key));
  };

  interface ResolvedEdge {
    s: number;
    t: number;
    predicate?: string;
    weight?: number;
  }
  const resolved: ResolvedEdge[] = [];
  const directed = new Set<string>();
  const pairSeen = new Map<string, number>();
  const directedPairs = new Set<string>();
  for (const re of rawEdges) {
    if (!re) continue;
    const s = lookup(re.source ?? re.from);
    const t = lookup(re.target ?? re.to);
    if (s === undefined || t === undefined || s === t) continue;
    const predicate = clean(re.predicate) ?? clean(re.type) ?? undefined;
    const dirKey = `${s}>${t}|${predicate ?? ''}`;
    if (directed.has(dirKey)) continue;
    directed.add(dirKey);
    directedPairs.add(`${s}>${t}`);
    const pairKey = s < t ? `${s}|${t}` : `${t}|${s}`;
    const existing = pairSeen.get(pairKey);
    if (existing !== undefined) {
      // Mismo par (otra dirección u otro predicado): conservar una sola arista física.
      const prev = resolved[existing]!;
      if (!prev.predicate && predicate) prev.predicate = predicate;
      continue;
    }
    pairSeen.set(pairKey, resolved.length);
    const edge: ResolvedEdge = { s, t };
    if (predicate) edge.predicate = predicate;
    if (typeof re.weight === 'number') edge.weight = re.weight;
    resolved.push(edge);
  }

  const generic = {
    nodes: normalizedNodes,
    edges: resolved.map((e) => ({
      source: registryIds[e.s],
      target: registryIds[e.t],
      weight: e.weight,
      bidirectional: directedPairs.has(`${e.t}>${e.s}`),
    })),
  };

  const ds = parseJsonGraphDataset(JSON.stringify(generic), fileName);
  ds.datasetId = `indice:${fileName}`;
  if (typeof parsed.schema === 'string') {
    ds.indiceMeta = {
      schemaVersion: parsed.schema,
      nodeCount: ds.nodes.length,
      edgeCount: ds.edges.length,
      ...(typeof parsed.generated_at === 'string' ? { generatedAt: parsed.generated_at } : {}),
    };
  }

  // parseJsonGraphDataset conserva el orden de nodos; anotar metadatos de registro.
  ds.nodes.forEach((node: GraphNode, i: number) => {
    const m = meta[i];
    node.registryId = registryIds[i];
    if (m?.registro) node.registro = m.registro;
    if (m?.subtipo) node.subtipo = m.subtipo;
    if (m?.concepts) node.concepts = m.concepts;
    if (m?.words !== undefined) {
      node.infoDensity = Math.max(0, Math.min(1, Math.log1p(m.words) / Math.log1p(8000)));
      ds.buffers.nodeInfoDensity[i] = node.infoDensity;
    }
  });

  // Anotar predicados tipados en las aristas y en typedOutgoing / typedIncoming.
  const byPair = new Map<string, ResolvedEdge>();
  for (const e of resolved) byPair.set(e.s < e.t ? `${e.s}|${e.t}` : `${e.t}|${e.s}`, e);
  for (const node of ds.nodes) {
    node.typedOutgoing = [];
    node.typedIncoming = [];
  }
  ds.edges.forEach((edge: GraphEdge) => {
    const a = edge.sourceIndex;
    const b = edge.targetIndex;
    const src = byPair.get(a < b ? `${a}|${b}` : `${b}|${a}`);
    if (!src?.predicate) return;
    edge.predicate = src.predicate;
    edge.kindFlags |= EdgeKindFlag.TYPED_PREDICATE;
    ds.buffers.edgeKindFlags[edge.index] = edge.kindFlags;
    const from = ds.nodes[src.s];
    const to = ds.nodes[src.t];
    if (!from || !to) return;
    from.typedOutgoing!.push({ predicate: src.predicate, targetId: to.id, targetLabel: to.label });
    to.typedIncoming!.push({ predicate: src.predicate, sourceId: from.id, sourceLabel: from.label });
  });
  fillEdgeRelTypes(ds.buffers, ds.edges);

  return ds;
}

/**
 * Punto de entrada único para JSON locales del sandbox (archivo elegido, arrastrado o
 * `/private-indice.json`): usa el adaptador de índice maestro cuando corresponde y,
 * si no, el importador genérico `{ nodes, edges | links }`.
 */
export function parseSandboxGraphJson(rawText: string, fileName: string): GraphDataset {
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    parsed = null;
  }
  if (parsed && isIndiceMaestro(parsed)) return indiceMaestroToGraphDataset(parsed, fileName);
  return parseJsonGraphDataset(rawText, fileName);
}

export const PRIVATE_INDICE_URL = '/private-indice.json';

/**
 * Intenta leer `/private-indice.json` servido localmente. Devuelve `null` si no existe
 * (repo público por defecto) o no es válido, sin escribir errores en consola.
 */
export async function fetchPrivateIndice(
  fetchImpl: typeof fetch = fetch,
  url: string = PRIVATE_INDICE_URL,
): Promise<GraphDataset | null> {
  try {
    const res = await fetchImpl(url, { cache: 'no-store' });
    if (!res.ok) return null;
    const text = await res.text();
    const trimmed = text.trim();
    // El fallback SPA de algunos servidores devuelve index.html con 200 si falta el archivo.
    if (!trimmed.startsWith('{')) return null;
    return parseSandboxGraphJson(trimmed, 'private-indice.json');
  } catch {
    return null;
  }
}

/** `?source=private` pide explícitamente el índice privado local. */
export function wantsPrivateSource(search: string): boolean {
  try {
    return new URLSearchParams(search).get('source') === 'private';
  } catch {
    return false;
  }
}
