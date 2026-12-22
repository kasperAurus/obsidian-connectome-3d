import type {
  CsrAdjacency,
  GraphDataset,
  NodeConnectionItem,
  PathfinderResult,
} from '../types';
import { buildCsrAndMasses } from '../simulation/weights';

/**
 * Garantiza que el dataset disponga de su estructura CSR lista para BFS y consultas de foco.
 */
export function ensureDatasetCsr(dataset: GraphDataset): CsrAdjacency {
  if (dataset.csr && dataset.csr.offsets.length === dataset.buffers.nodeCount + 1) {
    return dataset.csr;
  }
  const b = dataset.buffers;
  const built = buildCsrAndMasses(
    b.nodeCount,
    b.edgeSources,
    b.edgeTargets,
    b.edgeWeights,
    b.edgeKindFlags,
    b.nodeFlags,
    b.nodeInfoDensity,
  );
  dataset.csr = built.full;
  return built.full;
}

/**
 * Pathfinder `A → B` por BFS sobre CSR (< 2 ms en 12K–15K nodos).
 * Devuelve los nodos de la ruta más corta y un mapa `edgeIdx -> 4 (fwd) | 5 (rev)`
 * para animar pulsos direccionales en el shader de fibras.
 */
export function findShortestPathCSR(
  dataset: GraphDataset,
  startIdx: number,
  endIdx: number,
): PathfinderResult {
  const N = dataset.buffers.nodeCount;
  const edgeDirections = new Map<number, 4 | 5>();

  if (
    startIdx < 0 ||
    endIdx < 0 ||
    startIdx >= N ||
    endIdx >= N ||
    startIdx === endIdx
  ) {
    return { found: false, nodes: [], edgeDirections, hops: 0 };
  }

  const csr = ensureDatasetCsr(dataset);
  const prevNode = new Int32Array(N);
  prevNode.fill(-1);
  const prevEdge = new Int32Array(N);
  prevEdge.fill(-1);
  const visited = new Uint8Array(N);
  const queue = new Int32Array(N);

  let head = 0;
  let tail = 0;
  visited[startIdx] = 1;
  queue[tail++] = startIdx;
  let found = false;

  while (head < tail) {
    const u = queue[head++]!;
    if (u === endIdx) {
      found = true;
      break;
    }
    const s = csr.offsets[u]!;
    const e = csr.offsets[u + 1]!;
    for (let k = s; k < e; k++) {
      const v = csr.neighbors[k]!;
      if (visited[v] === 0) {
        visited[v] = 1;
        prevNode[v] = u;
        prevEdge[v] = csr.edgeIndices[k]!;
        queue[tail++] = v;
      }
    }
  }

  if (!found) {
    return { found: false, nodes: [], edgeDirections, hops: 0 };
  }

  const revNodes: number[] = [];
  const eSrc = dataset.buffers.edgeSources;
  let cur = endIdx;
  while (cur !== -1) {
    revNodes.push(cur);
    const pe = prevEdge[cur]!;
    const pn = prevNode[cur]!;
    if (pe !== -1 && pn !== -1) {
      const isFwd = eSrc[pe] === pn;
      edgeDirections.set(pe, isFwd ? 4 : 5);
    }
    cur = pn;
  }

  const nodes = revNodes.reverse();
  return {
    found: true,
    nodes,
    edgeDirections,
    hops: Math.max(0, nodes.length - 1),
  };
}

/**
 * Lista las conexiones directas de una neurona ordenadas por peso `w_ij` descendente
 * con direccionalidad (`1 = Saliente`, `2 = Entrante`, `3 = Bidireccional`).
 */
export function getNodeConnections(
  dataset: GraphDataset,
  nodeIndex: number,
  limit = 24,
): NodeConnectionItem[] {
  if (nodeIndex < 0 || nodeIndex >= dataset.buffers.nodeCount) return [];
  const csr = ensureDatasetCsr(dataset);
  const s = csr.offsets[nodeIndex]!;
  const e = csr.offsets[nodeIndex + 1]!;
  const items: NodeConnectionItem[] = [];

  for (let k = s; k < e; k++) {
    const dirRaw = csr.directions[k]!;
    const direction: 1 | 2 | 3 = dirRaw === 2 ? 2 : dirRaw === 3 ? 3 : 1;
    items.push({
      neighborIndex: csr.neighbors[k]!,
      edgeIndex: csr.edgeIndices[k]!,
      weight: csr.weights[k]!,
      direction,
    });
  }

  items.sort((a, b) => b.weight - a.weight);
  return limit > 0 && items.length > limit ? items.slice(0, limit) : items;
}
