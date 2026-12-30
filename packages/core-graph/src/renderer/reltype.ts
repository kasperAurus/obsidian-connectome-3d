import { EdgeKindFlag, type GraphDataset, type GraphEdge, type GraphSimulationBuffers } from '../types';
import { LEAF_EDGE_META_BIT } from './edge-priority';

/**
 * IDs que `EDGE_VERTEX_SHADER` lee de `(packed >> 8) & 15`.
 * 0 = ausente (visual por defecto 3C).
 */
export const EdgeRelType = {
  NONE: 0,
  PARENT: 1,
  CONCEPTS: 2,
  ENTITIES: 3,
  SOURCES: 4,
  CONTINUES: 5,
  RELATED: 6,
  CONTRADICTS: 7,
  TAG: 8,
  PROJECT: 9,
} as const;

export type EdgeRelTypeId = (typeof EdgeRelType)[keyof typeof EdgeRelType];

const PREDICATE_TO_RELTYPE: Readonly<Record<string, number>> = {
  parent: EdgeRelType.PARENT,
  extends: EdgeRelType.PARENT,
  concepts: EdgeRelType.CONCEPTS,
  concept: EdgeRelType.CONCEPTS,
  entities: EdgeRelType.ENTITIES,
  entity: EdgeRelType.ENTITIES,
  sources: EdgeRelType.SOURCES,
  source: EdgeRelType.SOURCES,
  continues: EdgeRelType.CONTINUES,
  related: EdgeRelType.RELATED,
  supports: EdgeRelType.RELATED,
  contradicts: EdgeRelType.CONTRADICTS,
  tag: EdgeRelType.TAG,
  tags: EdgeRelType.TAG,
  project: EdgeRelType.PROJECT,
};

export function predicateToRelType(predicate: string | undefined | null): number {
  if (!predicate) return EdgeRelType.NONE;
  const key = predicate.trim().toLowerCase().replace(/^#/, '');
  return PREDICATE_TO_RELTYPE[key] ?? EdgeRelType.NONE;
}

export function relTypeForEdge(edge: Pick<GraphEdge, 'predicate' | 'kindFlags'> | undefined, kindFlags: number): number {
  const fromPred = predicateToRelType(edge?.predicate);
  if (fromPred !== EdgeRelType.NONE) return fromPred;
  if ((kindFlags & EdgeKindFlag.SHARED_TAG) !== 0) return EdgeRelType.TAG;
  return EdgeRelType.NONE;
}

export function fillEdgeRelTypes(
  buffers: GraphSimulationBuffers,
  edges: ReadonlyArray<Pick<GraphEdge, 'predicate' | 'kindFlags'>>,
): void {
  const n = Math.min(buffers.edgeCount, buffers.edgeRelType.length, edges.length);
  for (let e = 0; e < n; e++) {
    const flags = buffers.edgeKindFlags[e] ?? edges[e]?.kindFlags ?? 0;
    buffers.edgeRelType[e] = relTypeForEdge(edges[e], flags);
  }
}

export function syncDatasetEdgeRelTypes(dataset: GraphDataset): void {
  fillEdgeRelTypes(dataset.buffers, dataset.edges);
}

/** Empaqueta flags (bits 0–7), relType (bits 8–11) y leaf (bit 16) sin colisión. */
export function packEdgeMetaW(kindFlags: number, relType: number, leafBit: number): number {
  return ((kindFlags & 0xff) | ((relType & 0x0f) << 8) | (leafBit & LEAF_EDGE_META_BIT)) >>> 0;
}

export function unpackEdgeMetaW(packed: number): { kindFlags: number; relType: number; leafBit: number } {
  const p = packed >>> 0;
  return {
    kindFlags: p & 0xff,
    relType: (p >> 8) & 0x0f,
    leafBit: p & LEAF_EDGE_META_BIT,
  };
}

export function resolveEdgeRelType(buffers: GraphSimulationBuffers, edgeIndex: number, edge?: GraphEdge): number {
  const stored = buffers.edgeRelType?.[edgeIndex];
  if (typeof stored === 'number' && stored !== 0) return stored & 0x0f;
  return relTypeForEdge(edge, buffers.edgeKindFlags[edgeIndex] ?? 0);
}
