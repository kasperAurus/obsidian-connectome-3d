import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyLeafOrbits,
  buildCsrAndMasses,
  computeEdgeDrawOrder,
  computeHierarchicalEdgeBundling,
  computeRealDegrees,
  copyEdgeP0P1,
  EdgeKindFlag,
  evalCubicBezier,
  evalQuadraticMid,
  isLeafEdge,
  isLeafNode,
  MACRO_CAM_DIST,
  meanLeafAngularSpread,
  NodeFlag,
  shouldDiscardMacroEdge,
  updateClusterCentroids,
  visiblePriorityPrefix,
} from '../../packages/core-graph/src/index.ts';

interface SynthGraph {
  nodeCount: number;
  edgeCount: number;
  positions: Float32Array;
  nodeFlags: Uint8Array;
  clusterL1: Uint32Array;
  clusterL0: Uint32Array;
  edgeSources: Uint32Array;
  edgeTargets: Uint32Array;
  edgeWeights: Float32Array;
  edgeKindFlags: Uint8Array;
  centroidsL1: Float32Array;
  centroidsL0: Float32Array;
  vaultCenter: [number, number, number];
}

function buildBundlingFixture(): SynthGraph {
  // 2 campos L1 × 2 subzonas L0, posiciones sintéticas deterministas.
  const nodeCount = 16;
  const positions = new Float32Array(nodeCount * 3);
  const nodeFlags = new Uint8Array(nodeCount);
  const clusterL1 = new Uint32Array(nodeCount);
  const clusterL0 = new Uint32Array(nodeCount);
  for (let i = 0; i < nodeCount; i++) {
    const l1 = i < 8 ? 0 : 1;
    const l0 = i < 4 ? 0 : i < 8 ? 1 : i < 12 ? 2 : 3;
    clusterL1[i] = l1;
    clusterL0[i] = l0;
    const cx = l1 === 0 ? -40 : 40;
    const cy = l0 % 2 === 0 ? -12 : 12;
    positions[i * 3] = cx + ((i % 4) - 1.5) * 4;
    positions[i * 3 + 1] = cy + ((i % 3) - 1) * 3;
    positions[i * 3 + 2] = ((i * 7) % 5) - 2;
  }
  nodeFlags[0] = NodeFlag.HUB;
  nodeFlags[8] = NodeFlag.HUB;

  const pairs: Array<[number, number, number, number]> = [];
  // Intra-L0
  pairs.push([0, 1, 0.82, 0], [1, 2, 0.74, 0], [8, 9, 0.8, 0]);
  // Same L1, different L0
  pairs.push([0, 5, 0.55, 0], [1, 6, 0.48, 0], [2, 7, 0.51, 0], [8, 13, 0.5, 0]);
  // Different L1 (mismo par de clusters, varias fibras)
  pairs.push([0, 8, 0.7, 0], [1, 9, 0.42, 0], [2, 10, 0.38, 0], [3, 11, 0.33, 0]);
  pairs.push([4, 12, 0.36, 0], [5, 13, 0.31, 0]);
  // FUTURE_LINK
  pairs.push([6, 14, 0.2, EdgeKindFlag.FUTURE_LINK]);

  const edgeCount = pairs.length;
  const edgeSources = new Uint32Array(edgeCount);
  const edgeTargets = new Uint32Array(edgeCount);
  const edgeWeights = new Float32Array(edgeCount);
  const edgeKindFlags = new Uint8Array(edgeCount);
  for (let e = 0; e < edgeCount; e++) {
    edgeSources[e] = pairs[e]![0];
    edgeTargets[e] = pairs[e]![1];
    edgeWeights[e] = pairs[e]![2];
    edgeKindFlags[e] = pairs[e]![3] || EdgeKindFlag.EXPLICIT_LINK;
  }

  const centroidsL1 = new Float32Array(16 * 3);
  const centroidsL0 = new Float32Array(4 * 3);
  const { vaultCenter } = updateClusterCentroids(
    nodeCount,
    positions,
    nodeFlags,
    clusterL1,
    clusterL0,
    2,
    4,
    centroidsL1,
    centroidsL0,
  );
  return {
    nodeCount,
    edgeCount,
    positions,
    nodeFlags,
    clusterL1,
    clusterL0,
    edgeSources,
    edgeTargets,
    edgeWeights,
    edgeKindFlags,
    centroidsL1,
    centroidsL0,
    vaultCenter,
  };
}

function runHeb(g: SynthGraph, bundling: number | undefined, out: Float32Array, out2?: Float32Array): void {
  computeHierarchicalEdgeBundling(
    g.edgeCount,
    g.edgeSources,
    g.edgeTargets,
    g.edgeWeights,
    g.edgeKindFlags,
    g.positions,
    g.clusterL1,
    g.clusterL0,
    g.centroidsL1,
    g.centroidsL0,
    g.vaultCenter,
    out,
    bundling === undefined && !out2 ? undefined : { edgeBundling: bundling ?? 0, outControlPoints2: out2 },
  );
}

function allFinite(arr: Float32Array): boolean {
  for (let i = 0; i < arr.length; i++) {
    if (!Number.isFinite(arr[i]!)) return false;
  }
  return true;
}

describe('Fase 3B · tractografía cúbica', () => {
  it('edgeBundling = 0 reproduce exactamente los puntos de control previos', () => {
    const g = buildBundlingFixture();
    const prior = new Float32Array(g.edgeCount * 3);
    const now = new Float32Array(g.edgeCount * 3);
    const now2 = new Float32Array(g.edgeCount * 3);
    runHeb(g, undefined, prior);
    runHeb(g, 0, now, now2);
    for (let i = 0; i < prior.length; i++) {
      assert.equal(now[i], prior[i], `ctrl[${i}]`);
      assert.equal(now2[i], prior[i], `ctrl2[${i}]`);
    }
  });

  it('fibras del mismo par de clusters acercan sus puntos medios frente a curvas sin bundling', () => {
    const g = buildBundlingFixture();
    const unbundled = new Float32Array(g.edgeCount * 3);
    const c1 = new Float32Array(g.edgeCount * 3);
    const c2 = new Float32Array(g.edgeCount * 3);
    runHeb(g, 0, unbundled);
    c1.set(unbundled);
    runHeb(g, 0.68, c1, c2);

    const pairEdges: number[] = [];
    for (let e = 0; e < g.edgeCount; e++) {
      const u = g.edgeSources[e]!;
      const v = g.edgeTargets[e]!;
      if (g.clusterL1[u] !== g.clusterL1[v] && ((g.edgeKindFlags[e] ?? 0) & EdgeKindFlag.FUTURE_LINK) === 0) {
        pairEdges.push(e);
      }
    }
    assert.ok(pairEdges.length >= 4);

    const midU = new Float32Array(3);
    const midB = new Float32Array(3);
    const unbundledMids: number[][] = [];
    const bundledMids: number[][] = [];
    for (const e of pairEdges) {
      const u = g.edgeSources[e]!;
      const v = g.edgeTargets[e]!;
      evalQuadraticMid(
        g.positions[u * 3]!, g.positions[u * 3 + 1]!, g.positions[u * 3 + 2]!,
        unbundled[e * 3]!, unbundled[e * 3 + 1]!, unbundled[e * 3 + 2]!,
        g.positions[v * 3]!, g.positions[v * 3 + 1]!, g.positions[v * 3 + 2]!,
        midU,
      );
      evalCubicBezier(
        g.positions[u * 3]!, g.positions[u * 3 + 1]!, g.positions[u * 3 + 2]!,
        c1[e * 3]!, c1[e * 3 + 1]!, c1[e * 3 + 2]!,
        c2[e * 3]!, c2[e * 3 + 1]!, c2[e * 3 + 2]!,
        g.positions[v * 3]!, g.positions[v * 3 + 1]!, g.positions[v * 3 + 2]!,
        0.5,
        midB,
      );
      unbundledMids.push([midU[0]!, midU[1]!, midU[2]!]);
      bundledMids.push([midB[0]!, midB[1]!, midB[2]!]);
    }

    const meanSep = (mids: number[][]): number => {
      let s = 0;
      let n = 0;
      for (let i = 0; i < mids.length; i++) {
        for (let j = i + 1; j < mids.length; j++) {
          const a = mids[i]!;
          const b = mids[j]!;
          s += Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
          n++;
        }
      }
      return n > 0 ? s / n : 0;
    };

    const sepU = meanSep(unbundledMids);
    const sepB = meanSep(bundledMids);
    assert.ok(sepU > 1e-3, `separación unbundled demasiado pequeña: ${sepU}`);
    assert.ok(
      sepB < 0.45 * sepU,
      `bundled ${sepB.toFixed(3)} no es < 45% de unbundled ${sepU.toFixed(3)}`,
    );
  });

  it('cero NaN, FUTURE_LINK intacto y resultado determinista', () => {
    const g = buildBundlingFixture();
    const a1 = new Float32Array(g.edgeCount * 3);
    const a2 = new Float32Array(g.edgeCount * 3);
    const b1 = new Float32Array(g.edgeCount * 3);
    const b2 = new Float32Array(g.edgeCount * 3);
    runHeb(g, 0.68, a1, a2);
    runHeb(g, 0.68, b1, b2);
    assert.equal(allFinite(a1) && allFinite(a2), true);
    for (let i = 0; i < a1.length; i++) {
      assert.equal(a1[i], b1[i]);
      assert.equal(a2[i], b2[i]);
    }
    const fut = g.edgeCount - 1;
    const u = g.edgeSources[fut]!;
    const v = g.edgeTargets[fut]!;
    const mx = (g.positions[u * 3]! + g.positions[v * 3]!) * 0.5;
    const my = (g.positions[u * 3 + 1]! + g.positions[v * 3 + 1]!) * 0.5 + 16;
    const mz = (g.positions[u * 3 + 2]! + g.positions[v * 3 + 2]!) * 0.5;
    assert.ok(Math.abs(a1[fut * 3]! - mx) < 1e-5);
    assert.ok(Math.abs(a1[fut * 3 + 1]! - my) < 1e-5);
    assert.ok(Math.abs(a1[fut * 3 + 2]! - mz) < 1e-5);
    assert.equal(a2[fut * 3], a1[fut * 3]);
    assert.equal(a2[fut * 3 + 1], a1[fut * 3 + 1]);
    assert.equal(a2[fut * 3 + 2], a1[fut * 3 + 2]);
  });
});

function buildLeafFixture(): {
  nodeCount: number;
  positions: Float32Array;
  nodeFlags: Uint8Array;
  clusterL1: Uint32Array;
  centroidsL1: Float32Array;
  edgeSources: Uint32Array;
  edgeTargets: Uint32Array;
  edgeWeights: Float32Array;
  edgeKindFlags: Uint8Array;
  info: Float32Array;
} {
  // Hub 0 en el origen del campo; hojas 1..8 en un rayo (erizo); pinned 9; hub no se mueve.
  const nodeCount = 12;
  const positions = new Float32Array(nodeCount * 3);
  const nodeFlags = new Uint8Array(nodeCount);
  const clusterL1 = new Uint32Array(nodeCount);
  nodeFlags[0] = NodeFlag.HUB;
  positions[0] = 20;
  positions[1] = 0;
  positions[2] = 0;
  for (let i = 1; i <= 8; i++) {
    positions[i * 3] = 20 + i * 3.2;
    positions[i * 3 + 1] = 0.15 * (i % 2);
    positions[i * 3 + 2] = 0;
    clusterL1[i] = 0;
  }
  nodeFlags[9] = NodeFlag.PINNED;
  positions[9 * 3] = 28;
  positions[9 * 3 + 1] = 6;
  positions[9 * 3 + 2] = 1;
  // Nodos internos 10, 11 para que el hub tenga grado alto
  positions[10 * 3] = 16;
  positions[10 * 3 + 1] = 4;
  positions[11 * 3] = 16;
  positions[11 * 3 + 1] = -4;
  clusterL1[10] = 0;
  clusterL1[11] = 0;

  const edges: Array<[number, number, number]> = [];
  for (let i = 1; i <= 8; i++) edges.push([0, i, 0.4]);
  edges.push([0, 9, 0.5], [0, 10, 0.7], [0, 11, 0.7], [10, 11, 0.6]);
  const edgeCount = edges.length;
  const edgeSources = new Uint32Array(edgeCount);
  const edgeTargets = new Uint32Array(edgeCount);
  const edgeWeights = new Float32Array(edgeCount);
  const edgeKindFlags = new Uint8Array(edgeCount);
  for (let e = 0; e < edgeCount; e++) {
    edgeSources[e] = edges[e]![0];
    edgeTargets[e] = edges[e]![1];
    edgeWeights[e] = edges[e]![2];
    edgeKindFlags[e] = EdgeKindFlag.EXPLICIT_LINK;
  }
  const centroidsL1 = new Float32Array(16 * 3);
  centroidsL1[0] = 0;
  centroidsL1[1] = 0;
  centroidsL1[2] = 0;
  return {
    nodeCount,
    positions,
    nodeFlags,
    clusterL1,
    centroidsL1,
    edgeSources,
    edgeTargets,
    edgeWeights,
    edgeKindFlags,
    info: new Float32Array(nodeCount).fill(0.4),
  };
}

describe('Fase 3B · órbitas periféricas de hojas', () => {
  it('mantiene hojas cerca del padre, no mueve hubs/pinned, abre el erizo y es determinista', () => {
    const fx = buildLeafFixture();
    const csr = buildCsrAndMasses(
      fx.nodeCount,
      fx.edgeSources,
      fx.edgeTargets,
      fx.edgeWeights,
      fx.edgeKindFlags,
      fx.nodeFlags,
      fx.info,
    );
    const degrees = new Uint32Array(fx.nodeCount);
    computeRealDegrees(fx.nodeCount, csr.full, fx.nodeFlags, fx.edgeKindFlags, degrees);

    const before = new Float32Array(fx.positions);
    const parentOf = new Int32Array(fx.nodeCount);
    parentOf.fill(-1);
    for (let i = 1; i <= 8; i++) parentOf[i] = 0;
    const spreadBefore = meanLeafAngularSpread(
      fx.nodeCount,
      before,
      fx.nodeFlags,
      degrees,
      parentOf,
      [0, 0, 0],
    );

    const posA = new Float32Array(before);
    const resA = applyLeafOrbits({
      nodeCount: fx.nodeCount,
      positions: posA,
      nodeFlags: fx.nodeFlags,
      clusterL1: fx.clusterL1,
      centroidsL1: fx.centroidsL1,
      csr: csr.full,
      edgeKindFlags: fx.edgeKindFlags,
      leafOrbit: 1,
    });
    const posB = new Float32Array(before);
    applyLeafOrbits({
      nodeCount: fx.nodeCount,
      positions: posB,
      nodeFlags: fx.nodeFlags,
      clusterL1: fx.clusterL1,
      centroidsL1: fx.centroidsL1,
      csr: csr.full,
      edgeKindFlags: fx.edgeKindFlags,
      leafOrbit: 1,
    });

    for (let i = 0; i < posA.length; i++) assert.equal(posA[i], posB[i]);

    // Hub y pinned intactos
    assert.equal(posA[0], before[0]);
    assert.equal(posA[1], before[1]);
    assert.equal(posA[2], before[2]);
    assert.equal(posA[9 * 3], before[9 * 3]);
    assert.equal(posA[9 * 3 + 1], before[9 * 3 + 1]);
    assert.equal(posA[9 * 3 + 2], before[9 * 3 + 2]);

    let maxOrig = 0;
    for (let i = 1; i <= 8; i++) {
      const d0 = Math.hypot(before[i * 3]! - before[0]!, before[i * 3 + 1]! - before[1]!, before[i * 3 + 2]! - before[2]!);
      if (d0 > maxOrig) maxOrig = d0;
    }
    const rMax = 0.9 * maxOrig;
    for (let i = 1; i <= 8; i++) {
      const d1 = Math.hypot(posA[i * 3]! - posA[0]!, posA[i * 3 + 1]! - posA[1]!, posA[i * 3 + 2]! - posA[2]!);
      assert.ok(d1 <= rMax + 1e-3, `hoja ${i} dist=${d1} r_max=${rMax}`);
      assert.equal(isLeafNode(fx.nodeFlags[i]!, degrees[i]!), true);
    }

    const spreadAfter = meanLeafAngularSpread(
      fx.nodeCount,
      posA,
      fx.nodeFlags,
      degrees,
      parentOf,
      [0, 0, 0],
    );
    assert.ok(spreadAfter > spreadBefore + 0.05, `spread ${spreadBefore} -> ${spreadAfter}`);
    assert.ok(resA.leafCount >= 8);
  });
});

describe('Fase 3B · prioridad de fibras y aligerado Macro', () => {
  it('la cola concentra capilares de hoja de bajo peso y el prefijo retiene troncos', () => {
    const nodeCount = 10;
    const nodeFlags = new Uint8Array(nodeCount);
    const clusterL1 = new Uint32Array(nodeCount);
    nodeFlags[0] = NodeFlag.HUB;
    nodeFlags[1] = NodeFlag.HUB;
    clusterL1[0] = 0;
    clusterL1[1] = 1;
    for (let i = 2; i < 10; i++) clusterL1[i] = i < 6 ? 0 : 1;

    const edges: Array<[number, number, number]> = [
      [0, 1, 0.92], // tronco inter-hub
      [0, 2, 0.8],
      [1, 6, 0.78],
      [2, 3, 0.22], // hoja-bajo
      [3, 4, 0.18],
      [6, 7, 0.16],
      [7, 8, 0.14],
      [4, 5, 0.12],
    ];
    const E = edges.length;
    const edgeSources = new Uint32Array(E);
    const edgeTargets = new Uint32Array(E);
    const edgeWeights = new Float32Array(E);
    const edgeKindFlags = new Uint8Array(E);
    for (let e = 0; e < E; e++) {
      edgeSources[e] = edges[e]![0];
      edgeTargets[e] = edges[e]![1];
      edgeWeights[e] = edges[e]![2];
      edgeKindFlags[e] = EdgeKindFlag.EXPLICIT_LINK;
    }
    const csr = buildCsrAndMasses(
      nodeCount,
      edgeSources,
      edgeTargets,
      edgeWeights,
      edgeKindFlags,
      nodeFlags,
      new Float32Array(nodeCount).fill(0.4),
    );
    const degrees = new Uint32Array(nodeCount);
    computeRealDegrees(nodeCount, csr.full, nodeFlags, edgeKindFlags, degrees);
    const order = computeEdgeDrawOrder({
      edgeCount: E,
      nodeCount,
      edgeSources,
      edgeTargets,
      edgeWeights,
      edgeKindFlags,
      nodeFlags,
      clusterL1,
      degrees,
    });

    const prefix = new Set<number>();
    for (let i = 0; i < 3; i++) prefix.add(order[i]!);
    assert.equal(prefix.has(0), true, 'tronco inter-hub debe quedar en el prefijo');
    assert.equal(prefix.has(1) || prefix.has(2), true);

    const tail = [order[E - 1]!, order[E - 2]!, order[E - 3]!];
    for (const e of tail) {
      const u = edgeSources[e]!;
      const v = edgeTargets[e]!;
      assert.equal(isLeafEdge(u, v, degrees, nodeFlags), true, `cola e=${e} debería ser hoja`);
      assert.ok(edgeWeights[e]! <= 0.22);
    }
  });

  it('Micro no descarta extras; Macro solo capilares de hoja no enfocados', () => {
    const leafLow = {
      camDist: 80,
      minEdgeWeight: 0.28,
      edgeThinning: 0.7,
      weight: 0.30,
      leafEdge: true,
      focused: false,
      path: false,
      roi: false,
      future: false,
    };
    assert.equal(shouldDiscardMacroEdge(leafLow), false);

    const macroLeaf = { ...leafLow, camDist: 320 };
    assert.equal(shouldDiscardMacroEdge(macroLeaf), true);

    assert.equal(shouldDiscardMacroEdge({ ...macroLeaf, focused: true }), false);
    assert.equal(shouldDiscardMacroEdge({ ...macroLeaf, path: true }), false);
    assert.equal(shouldDiscardMacroEdge({ ...macroLeaf, roi: true }), false);
    assert.equal(shouldDiscardMacroEdge({ ...macroLeaf, leafEdge: false, weight: 0.3 }), false);
    assert.equal(shouldDiscardMacroEdge({ ...macroLeaf, weight: 0.9 }), false);
    assert.ok(MACRO_CAM_DIST === 190);

    const order = new Uint32Array([0, 1, 2, 3]);
    const weights = new Float32Array([0.9, 0.7, 0.2, 0.15]);
    const leafFlags = new Uint8Array([0, 0, 1, 1]);
    const micro = visiblePriorityPrefix(order, 4, 80, 0.28, 0.7, weights, leafFlags, false);
    assert.equal(micro, 4);
    const macro = visiblePriorityPrefix(order, 4, 320, 0.28, 0.7, weights, leafFlags, false);
    assert.ok(macro < 4);
    assert.ok(macro >= 2);
    const keep = visiblePriorityPrefix(order, 4, 320, 0.28, 0.7, weights, leafFlags, true);
    assert.equal(keep, 4);
  });

  it('copyEdgeP0P1 respeta la permutación de prioridad', () => {
    const order = new Uint32Array([1, 0]);
    const sources = new Uint32Array([0, 1]);
    const targets = new Uint32Array([1, 0]);
    const positions = new Float32Array([0, 0, 0, 5, 0, 0]);
    const p0 = new Float32Array(6);
    const p1 = new Float32Array(6);
    copyEdgeP0P1(order, sources, targets, positions, p0, p1);
    assert.equal(p0[0], 5);
    assert.equal(p1[0], 0);
  });
});
