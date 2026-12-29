import {
  AuxNodeFlag,
  EdgeRelationType,
  NodeFlag,
  type GraphDataset,
  type GraphFilterState,
  type GraphNode,
  type NoteClassType,
  type RoiBridgeDiagnostic,
} from '../types';
import { ensureDatasetCsr } from './pathfinder';

/**
 * Actualiza las máscaras planas `buffers.nodeFocusState` y `buffers.edgeFocusState`
 * siguiendo la jerarquía de prioridades v4:
 *  1. Pathfinder `A → B` activo (pulsos direccionales `4` / `5`)
 *  2. Radar `[[?]]` y Periferia
 *  3. Filtro ROI de puentes entre 2+ campos (con diagnóstico de brechas estructurales)
 *  4. Foco de neurona (vecindario direccional 1–2 saltos o esfera espacial)
 *  5. Vista global sin atenuación
 */
export function computeFocusAndLensMasks(
  dataset: GraphDataset,
  filters: GraphFilterState,
): RoiBridgeDiagnostic | null {
  const b = dataset.buffers;
  const N = b.nodeCount;
  const E = b.edgeCount;
  const nf = b.nodeFocusState;
  const ef = b.edgeFocusState;
  const flags = b.nodeFlags;
  const auxFlags = b.nodeAuxFlags;
  const relTypes = b.edgeRelationType;
  const csr = ensureDatasetCsr(dataset);

  // 0. Aplicar máscara de colecciones / clases ontológicas (`hiddenClasses`)
  const hiddenSet =
    filters.hiddenClasses && filters.hiddenClasses.length > 0
      ? new Set<NoteClassType>(filters.hiddenClasses)
      : null;

  for (let i = 0; i < N; i++) {
    const node = dataset.nodes[i];
    const cls: NoteClassType =
      node?.noteClass ??
      (node?.domain === 'Tag'
        ? 'tag'
        : node?.isFuture
          ? 'future_concept'
          : 'other');
    const shouldHide = hiddenSet !== null && hiddenSet.has(cls);
    if (shouldHide) flags[i] = flags[i]! | NodeFlag.HIDDEN;
    else flags[i] = flags[i]! & ~NodeFlag.HIDDEN;
  }

  const applyHiddenEdgeCull = (): void => {
    if (!hiddenSet) return;
    for (let e = 0; e < E; e++) {
      const s = b.edgeSources[e]!;
      const t = b.edgeTargets[e]!;
      if (((flags[s]! | flags[t]!) & NodeFlag.HIDDEN) !== 0) {
        ef[e * 2] = -1.0;
      }
    }
  };

  // Reset de aristas
  for (let e = 0; e < E; e++) {
    ef[e * 2] = 1.0;
    ef[e * 2 + 1] = 0.0;
  }

  // Prioridad 1: Pathfinder A -> B
  if (filters.pathNodeIndices && filters.pathNodeIndices.length >= 2) {
    nf.fill(0.0);
    for (let e = 0; e < E; e++) ef[e * 2] = 0.0;

    for (let i = 0; i < filters.pathNodeIndices.length; i++) {
      const idx = filters.pathNodeIndices[i]!;
      if (idx >= 0 && idx < N) nf[idx] = 4.0;
    }

    filters.pathEdgeDirections?.forEach((dirCode, edgeIdx) => {
      if (edgeIdx >= 0 && edgeIdx < E) {
        ef[edgeIdx * 2] = 3.0;
        ef[edgeIdx * 2 + 1] = dirCode;
      }
    });
    applyHiddenEdgeCull();
    return null;
  }

  // Prioridad 2: Radar [[?]] y Periferia
  if (filters.radarMode) {
    nf.fill(0.0);
    for (let e = 0; e < E; e++) ef[e * 2] = 0.0;

    for (let i = 0; i < N; i++) {
      const isFut = ((flags[i] ?? 0) & NodeFlag.FUTURE) !== 0;
      const isPer = ((auxFlags[i] ?? 0) & AuxNodeFlag.PERIPHERAL) !== 0;
      if (isFut || isPer) nf[i] = 3.0;
    }

    for (let e = 0; e < E; e++) {
      const s = b.edgeSources[e]!;
      const t = b.edgeTargets[e]!;
      if (nf[s]! > 2.0 || nf[t]! > 2.0) {
        ef[e * 2] = 2.0;
        if (nf[s]! < 1.0) nf[s] = 1.8;
        if (nf[t]! < 1.0) nf[t] = 1.8;
      }
    }
    applyHiddenEdgeCull();
    return null;
  }

  // Prioridad 3: Filtro ROI de puentes entre 2+ campos
  if (filters.roiMode) {
    const selZones = new Set<number>(filters.roiClusterIndices ?? []);
    if (selZones.size === 0) {
      for (let k = 0; k < dataset.clusters.length; k++) {
        const c = dataset.clusters[k];
        if (c?.roiSelected) selZones.add(c.index);
      }
    }

    if (selZones.size < 2) {
      nf.fill(1.0);
      return {
        selectedClusterCount: selZones.size,
        bridgeEdgeCount: 0,
        bridgeNodeCount: 0,
        isStructuralGap: false,
      };
    }

    nf.fill(0.0);
    for (let e = 0; e < E; e++) ef[e * 2] = 0.0;

    let bridgeEdgeCount = 0;
    const bridgeNodes = new Set<number>();

    for (let e = 0; e < E; e++) {
      const s = b.edgeSources[e]!;
      const t = b.edgeTargets[e]!;
      const cs = b.nodeClusterIds[s]!;
      const ct = b.nodeClusterIds[t]!;
      if (cs !== ct && selZones.has(cs) && selZones.has(ct)) {
        ef[e * 2] = 2.5;
        nf[s] = 2.6;
        nf[t] = 2.6;
        bridgeEdgeCount++;
        bridgeNodes.add(s);
        bridgeNodes.add(t);
      }
    }

    applyHiddenEdgeCull();
    return {
      selectedClusterCount: selZones.size,
      bridgeEdgeCount,
      bridgeNodeCount: bridgeNodes.size,
      isStructuralGap: bridgeEdgeCount < 12,
    };
  }

  // Prioridad 4: Foco de neurona (Vecindario direccional o Esfera espacial)
  if (
    filters.focusNodeIndex !== null &&
    filters.focusNodeIndex >= 0 &&
    filters.focusNodeIndex < N &&
    filters.focusMode !== 'global'
  ) {
    const root = filters.focusNodeIndex;
    if (filters.focusMode === 'neighborhood') {
      nf.fill(0.0);
      for (let e = 0; e < E; e++) ef[e * 2] = 0.0;

      nf[root] = 3.0;
      const visited = new Uint8Array(N);
      visited[root] = 1;
      let frontier: number[] = [root];

      for (let hop = 0; hop < filters.focusHops; hop++) {
        const next: number[] = [];
        for (let f = 0; f < frontier.length; f++) {
          const u = frontier[f]!;
          const s = csr.offsets[u]!;
          const eEnd = csr.offsets[u + 1]!;
          for (let k = s; k < eEnd; k++) {
            const v = csr.neighbors[k]!;
            const eIdx = csr.edgeIndices[k]!;
            ef[eIdx * 2] = 2.0;

            // Direccionalidad directa en el 1er salto desde el nodo focal
            if (hop === 0 && u === root) {
              const dir = csr.directions[k]!;
              // 1=entrante(cian), 2=saliente(ámbar), 3=bidireccional(violeta)
              ef[eIdx * 2 + 1] = dir === 2 ? 1.0 : dir === 1 ? 2.0 : 3.0;
            }

            if (visited[v] === 0) {
              visited[v] = 1;
              nf[v] = 2.0;
              next.push(v);
            }
          }
        }
        frontier = next;
      }
    } else {
      const pos = b.nodePositions;
      const rx = pos[root * 3]!;
      const ry = pos[root * 3 + 1]!;
      const rz = pos[root * 3 + 2]!;
      const r2Max = filters.focusSphereRadius * filters.focusSphereRadius;

      for (let i = 0; i < N; i++) {
        const dx = pos[i * 3]! - rx;
        const dy = pos[i * 3 + 1]! - ry;
        const dz = pos[i * 3 + 2]! - rz;
        nf[i] = i === root ? 3.0 : dx * dx + dy * dy + dz * dz <= r2Max ? 2.0 : 0.0;
      }
      for (let e = 0; e < E; e++) {
        const s = b.edgeSources[e]!;
        const t = b.edgeTargets[e]!;
        ef[e * 2] = nf[s]! > 1.0 && nf[t]! > 1.0 ? 2.0 : 0.0;
      }
    }
    applyHiddenEdgeCull();
    return null;
  }

  // Prioridad 4.5: Filtro de relación tipada 3D (`continues`, `contradicts`, `concepts`, `sources`, `related`, `parent`, `tag`, `project`)
  if (filters.relationFilter !== undefined && filters.relationFilter !== 'all') {
    const targetRel = filters.relationFilter;
    nf.fill(0.0);
    const dirCode =
      targetRel === EdgeRelationType.CONTINUES
        ? 6.0
        : targetRel === EdgeRelationType.CONTRADICTS
          ? 7.0
          : targetRel === EdgeRelationType.SOURCES || targetRel === EdgeRelationType.PROJECT
            ? 8.0
            : targetRel === EdgeRelationType.TAG
              ? 9.0
              : 0.0;

    for (let e = 0; e < E; e++) {
      const s = b.edgeSources[e]!;
      const t = b.edgeTargets[e]!;
      if (((flags[s]! | flags[t]!) & NodeFlag.HIDDEN) !== 0) {
        ef[e * 2] = -1.0;
        continue;
      }
      if (relTypes[e] === targetRel) {
        ef[e * 2] = 2.6;
        ef[e * 2 + 1] = dirCode;
        nf[s] = 2.4;
        nf[t] = 2.4;
      } else {
        ef[e * 2] = -1.0;
      }
    }
    return null;
  }

  // Prioridad 5: Global
  nf.fill(1.0);
  applyHiddenEdgeCull();
  return null;
}

/**
 * Buscador instantáneo sin dependencias sobre etiquetas, tags y dominios de nodos.
 */
export function searchNodes(
  dataset: GraphDataset,
  query: string,
  limit = 20,
): GraphNode[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];

  const scored: Array<{ score: number; node: GraphNode }> = [];
  for (let i = 0; i < dataset.nodes.length; i++) {
    const node = dataset.nodes[i];
    if (!node) continue;
    const labelLow = node.label.toLowerCase();
    let score = -1;

    if (labelLow === q) score = 1000;
    else if (labelLow.startsWith(q)) score = 700;
    else if (labelLow.includes(q)) score = 400;
    else if (node.domain && node.domain.toLowerCase().includes(q)) score = 200;
    else if (node.tags && node.tags.some((t) => t.toLowerCase().includes(q))) score = 250;

    if (score >= 0) {
      scored.push({ score: score + Math.min(100, node.degree), node });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((item) => item.node);
}

/**
 * Migas de pan (últimos `maxItems = 5` nodos visitados sin duplicados consecutivos).
 */
export class BreadcrumbTrail {
  private readonly maxItems: number;
  private items: number[] = [];

  constructor(maxItems = 5) {
    this.maxItems = Math.max(1, maxItems);
  }

  public push(nodeIndex: number): readonly number[] {
    this.items = this.items.filter((idx) => idx !== nodeIndex);
    this.items.push(nodeIndex);
    if (this.items.length > this.maxItems) {
      this.items.shift();
    }
    return this.items;
  }

  public getItems(): readonly number[] {
    return this.items;
  }

  public clear(): void {
    this.items = [];
  }
}
