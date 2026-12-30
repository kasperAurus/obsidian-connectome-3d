/**
 * Empaqueta nodos nuevos al final del dataset para que `newNodeStartIndex`
 * coincida con el contrato del worker (`i >= newNodeStartIndex` ⇒ nodo nuevo).
 */

export interface PackableDataset {
  nodes: Array<{ index: number; id: string }>;
  edges: Array<{ index: number; sourceIndex: number; targetIndex: number }>;
  buffers: {
    nodeCount: number;
    nodePositions: Float32Array;
    nodeVelocities: Float32Array;
    nodeClusterIds: Uint32Array;
    nodeClusterL0: Uint32Array;
    nodeWeights: Float32Array;
    nodeRadii: Float32Array;
    nodeFlags: Uint8Array;
    nodeAuxFlags: Uint8Array;
    nodeMasses: Float32Array;
    nodeRecency: Float32Array;
    nodeBridgeScore: Float32Array;
    nodeParticipationPi?: Float32Array;
    nodeMixEntropy?: Float32Array;
    nodeInfoDensity: Float32Array;
    nodeFocusState: Float32Array;
    nodeTemperatures: Float32Array;
    nodeClassIds?: Uint8Array;
    edgeSources: Uint32Array;
    edgeTargets: Uint32Array;
  };
}

function permuteF32(src: Float32Array, order: number[], stride: number): Float32Array {
  const out = new Float32Array(src.length);
  for (let n = 0; n < order.length; n++) {
    const from = order[n]!;
    for (let k = 0; k < stride; k++) out[n * stride + k] = src[from * stride + k]!;
  }
  return out;
}

function permuteU32(src: Uint32Array, order: number[]): Uint32Array {
  const out = new Uint32Array(src.length);
  for (let n = 0; n < order.length; n++) out[n] = src[order[n]!]!;
  return out;
}

function permuteU8(src: Uint8Array, order: number[]): Uint8Array {
  const out = new Uint8Array(src.length);
  for (let n = 0; n < order.length; n++) out[n] = src[order[n]!]!;
  return out;
}

export function packNewNodesAtEnd(dataset: PackableDataset, previousIds: ReadonlySet<string>): number {
  const n = dataset.nodes.length;
  const existing: number[] = [];
  const fresh: number[] = [];
  for (let i = 0; i < n; i++) {
    const id = dataset.nodes[i]?.id ?? '';
    if (previousIds.has(id)) existing.push(i);
    else fresh.push(i);
  }
  const order = existing.concat(fresh);
  const inverse = new Int32Array(n);
  for (let nIdx = 0; nIdx < n; nIdx++) inverse[order[nIdx]!] = nIdx;

  const alreadyPacked = order.every((src, dst) => src === dst);
  if (!alreadyPacked) {
    const newNodes = order.map((src, dst) => {
      const node = dataset.nodes[src]!;
      node.index = dst;
      return node;
    });
    dataset.nodes = newNodes;

    const b = dataset.buffers;
    b.nodePositions = permuteF32(b.nodePositions, order, 3);
    b.nodeVelocities = permuteF32(b.nodeVelocities, order, 3);
    b.nodeClusterIds = permuteU32(b.nodeClusterIds, order);
    b.nodeClusterL0 = permuteU32(b.nodeClusterL0, order);
    b.nodeWeights = permuteF32(b.nodeWeights, order, 1);
    b.nodeRadii = permuteF32(b.nodeRadii, order, 1);
    b.nodeFlags = permuteU8(b.nodeFlags, order);
    b.nodeAuxFlags = permuteU8(b.nodeAuxFlags, order);
    b.nodeMasses = permuteF32(b.nodeMasses, order, 1);
    b.nodeRecency = permuteF32(b.nodeRecency, order, 1);
    b.nodeBridgeScore = permuteF32(b.nodeBridgeScore, order, 1);
    if (b.nodeParticipationPi) b.nodeParticipationPi = permuteF32(b.nodeParticipationPi, order, 1);
    if (b.nodeMixEntropy) b.nodeMixEntropy = permuteF32(b.nodeMixEntropy, order, 1);
    b.nodeInfoDensity = permuteF32(b.nodeInfoDensity, order, 1);
    b.nodeFocusState = permuteF32(b.nodeFocusState, order, 1);
    b.nodeTemperatures = permuteF32(b.nodeTemperatures, order, 1);
    if (b.nodeClassIds) b.nodeClassIds = permuteU8(b.nodeClassIds, order);

    for (let e = 0; e < b.edgeSources.length; e++) {
      b.edgeSources[e] = inverse[b.edgeSources[e]!]!;
      b.edgeTargets[e] = inverse[b.edgeTargets[e]!]!;
    }
    for (let e = 0; e < dataset.edges.length; e++) {
      const edge = dataset.edges[e]!;
      edge.sourceIndex = inverse[edge.sourceIndex]!;
      edge.targetIndex = inverse[edge.targetIndex]!;
    }
  } else {
    for (let i = 0; i < n; i++) dataset.nodes[i]!.index = i;
  }

  return existing.length;
}

export function computeNewNodeStartIndex(nodeIds: readonly string[], previousIds: ReadonlySet<string>): number {
  let start = nodeIds.length;
  for (let i = 0; i < nodeIds.length; i++) {
    if (!previousIds.has(nodeIds[i]!)) {
      start = i;
      break;
    }
  }
  return start;
}
