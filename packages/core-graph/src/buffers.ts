import type { GraphSimulationBuffers, RgbTuple } from './types';

export function allocateSimulationBuffers(
  nodeCount: number,
  edgeCount: number,
  clusterCount: number,
): GraphSimulationBuffers {
  const safeClusters = Math.max(1, clusterCount);
  const nodeFocusState = new Float32Array(nodeCount);
  nodeFocusState.fill(1.0);

  const nodeMasses = new Float32Array(nodeCount);
  nodeMasses.fill(1.0);

  const nodeRecency = new Float32Array(nodeCount);
  nodeRecency.fill(0.5);

  const nodeInfoDensity = new Float32Array(nodeCount);
  nodeInfoDensity.fill(0.35);

  const nodeTemperatures = new Float32Array(nodeCount);
  nodeTemperatures.fill(1.0);

  const edgeFocusState = new Float32Array(edgeCount * 2);
  for (let e = 0; e < edgeCount; e++) {
    edgeFocusState[e * 2] = 1.0;
    edgeFocusState[e * 2 + 1] = 0.0;
  }

  return {
    nodeCount,
    edgeCount,
    clusterCount: safeClusters,

    nodePositions: new Float32Array(nodeCount * 3),
    nodeVelocities: new Float32Array(nodeCount * 3),
    nodeClusterIds: new Uint32Array(nodeCount),
    nodeClusterL0: new Uint32Array(nodeCount),
    nodeWeights: new Float32Array(nodeCount),
    nodeRadii: new Float32Array(nodeCount),
    nodeFlags: new Uint8Array(nodeCount),
    nodeAuxFlags: new Uint8Array(nodeCount),
    nodeClassIds: new Uint8Array(nodeCount),

    nodeMasses,
    nodeRecency,
    nodeBridgeScore: new Float32Array(nodeCount),
    nodeParticipationPi: new Float32Array(nodeCount),
    nodeMixEntropy: new Float32Array(nodeCount),
    nodeInfoDensity,
    nodeFocusState,
    nodeTemperatures,

    edgeSources: new Uint32Array(edgeCount),
    edgeTargets: new Uint32Array(edgeCount),
    edgeWeights: new Float32Array(edgeCount),
    edgeKindFlags: new Uint8Array(edgeCount),
    edgeRelType: new Uint8Array(edgeCount),
    edgeBundleDensity: new Float32Array(edgeCount).fill(1),
    edgeFiberClass: new Float32Array(edgeCount),
    nodeHopDist: new Uint8Array(nodeCount),
    edgeHopPacked: new Float32Array(edgeCount),
    edgeControlPoints: new Float32Array(edgeCount * 3),
    edgeControlPoints2: new Float32Array(edgeCount * 3),
    edgeFocusState,

    clusterCentroids: new Float32Array(safeClusters * 3),
    clusterColorsRgb: new Float32Array(safeClusters * 3),
    clusterRadii: new Float32Array(safeClusters),
  };
}

export function hexToRgbNormalized(hex: string): RgbTuple {
  const normalized = hex.startsWith('#') ? hex.slice(1) : hex;
  if (normalized.length !== 6) return [0.38, 0.65, 0.98];

  const intValue = Number.parseInt(normalized, 16);
  if (Number.isNaN(intValue)) return [0.38, 0.65, 0.98];

  return [
    ((intValue >> 16) & 0xff) / 255,
    ((intValue >> 8) & 0xff) / 255,
    (intValue & 0xff) / 255,
  ];
}

export function rgbNormalizedToHex(r: number, g: number, b: number): string {
  const clampByte = (v: number): string =>
    Math.round(Math.max(0, Math.min(1, v)) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${clampByte(r)}${clampByte(g)}${clampByte(b)}`;
}
