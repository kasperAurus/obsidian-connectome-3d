import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_FILTER_STATE,
  DEFAULT_THEME_CONFIG,
  NodeFlag,
  allocateSimulationBuffers,
  mat4Create,
  mat4LookAt,
  mat4Multiply,
  mat4Perspective,
  pickNodeAtScreen,
  projectWorldToScreen,
  shaderHubRadiusPx,
  type FieldCluster,
  type GraphDataset,
  type GraphNode,
} from '../../packages/core-graph/src/index.ts';

function makeCluster(): FieldCluster {
  return {
    index: 0,
    id: 'c0',
    label: 'C0',
    sourceType: 'leiden',
    colorHex: '#88aaff',
    colorRgb: [0.5, 0.6, 1],
    centroid: [0, 0, 0],
    attractorStrength: 1,
    radius: 12,
    memberCount: 3,
    enabled: true,
  };
}

function makeNode(index: number, hub = false): GraphNode {
  return {
    index,
    id: `n${index}`,
    label: `N${index}`,
    clusterId: 0,
    degree: hub ? 8 : 2,
    isHub: hub,
  };
}

function makeDataset(
  positions: number[],
  radii: number[],
  flags: number[],
  focus?: number[],
): GraphDataset {
  const n = radii.length;
  const buffers = allocateSimulationBuffers(n, 0, 1);
  for (let i = 0; i < n; i++) {
    buffers.nodePositions[i * 3] = positions[i * 3]!;
    buffers.nodePositions[i * 3 + 1] = positions[i * 3 + 1]!;
    buffers.nodePositions[i * 3 + 2] = positions[i * 3 + 2]!;
    buffers.nodeRadii[i] = radii[i]!;
    buffers.nodeFlags[i] = flags[i]!;
    buffers.nodeFocusState[i] = focus?.[i] ?? 1;
    buffers.nodeClusterIds[i] = 0;
  }
  return {
    schemaVersion: 1,
    datasetId: 'pick-synth',
    nodes: radii.map((_, i) => makeNode(i, (flags[i]! & NodeFlag.HUB) !== 0)),
    edges: [],
    clusters: [makeCluster()],
    buffers,
    generatedAt: 0,
  };
}

function lookDownNegZ(eyeZ: number): { viewProj: Float32Array; viewW: number; viewH: number } {
  const view = mat4Create();
  const proj = mat4Create();
  const viewProj = mat4Create();
  mat4LookAt(view, 0, 0, eyeZ, 0, 0, 0, 0, 1, 0);
  mat4Perspective(proj, (52 * Math.PI) / 180, 1280 / 800, 0.08, 3500);
  mat4Multiply(viewProj, proj, view);
  return { viewProj, viewW: 1280, viewH: 800 };
}

describe('Picking alineado con shaders de nodo/hub', () => {
  it('si varios núcleos cubren el puntero, gana el de menor profundidad', () => {
    const ds = makeDataset(
      [0, 0, 0, 0.15, 0, -6],
      [1.4, 1.4],
      [0, 0],
    );
    const { viewProj, viewW, viewH } = lookDownNegZ(40);
    const scratch = new Float32Array(4);
    assert.equal(projectWorldToScreen(viewProj, 0, 0, 0, viewW, viewH, scratch), true);
    const hit = pickNodeAtScreen(
      ds, viewProj, viewW, viewH, scratch[0]!, scratch[1]!,
      { ...DEFAULT_THEME_CONFIG, sphereStyle: 1 },
      DEFAULT_FILTER_STATE,
    );
    assert.equal(hit, 0, 'el núcleo frontal (z=0) debe ganar al posterior (z=-6)');
  });

  it('omite nodos en el plano cercano y no los selecciona', () => {
    const ds = makeDataset(
      [0, 0, 39.92, 0, 0, 0],
      [1.2, 1.2],
      [0, 0],
    );
    const { viewProj, viewW, viewH } = lookDownNegZ(40);
    const scratch = new Float32Array(4);
    const nearVisible = projectWorldToScreen(viewProj, 0, 0, 39.92, viewW, viewH, scratch);
    const localX = nearVisible ? scratch[0]! : viewW * 0.5;
    const localY = nearVisible ? scratch[1]! : viewH * 0.5;
    const hit = pickNodeAtScreen(
      ds, viewProj, viewW, viewH, localX, localY,
      { ...DEFAULT_THEME_CONFIG, sphereStyle: 1 },
      DEFAULT_FILTER_STATE,
    );
    assert.notEqual(hit, 0, 'un nodo con clip.w ≤ 0.15 no debe ser pickable');
  });

  it('un hub grande con radio CSS > 38 px sigue siendo pickable fuera del antiguo tope', () => {
    const theme = { ...DEFAULT_THEME_CONFIG, sphereStyle: 0 as const, hubScale: 1.6, hubHierarchy: 0.8 };
    const hubR = shaderHubRadiusPx(3.6, NodeFlag.HUB, 1, theme, 800, 18, 52);
    assert.ok(hubR > 38, `radio CSS del hub=${hubR.toFixed(1)} debe superar el antiguo tope de 38 px`);

    const ds = makeDataset([0, 0, 0], [3.6], [NodeFlag.HUB]);
    const { viewProj, viewW, viewH } = lookDownNegZ(18);
    const scratch = new Float32Array(4);
    assert.equal(projectWorldToScreen(viewProj, 0, 0, 0, viewW, viewH, scratch), true);
    const offset = Math.min(hubR - 2, 46);
    const hit = pickNodeAtScreen(
      ds, viewProj, viewW, viewH, scratch[0]! + offset, scratch[1]!,
      theme, DEFAULT_FILTER_STATE, 5, { sphereStyle: 0, fovDeg: 52, cameraPosition: [0, 0, 18] },
    );
    assert.equal(hit, 0, `el hub debe seguir pickable a ${offset.toFixed(1)} px del centro`);
  });
});
