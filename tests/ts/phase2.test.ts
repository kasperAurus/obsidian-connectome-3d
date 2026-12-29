import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_FILTER_STATE,
  DEFAULT_THEME_CONFIG,
  DEFAULT_TOPOLOGY_CONFIG,
  DEFAULT_WEIGHT_PARAMS,
  EDGE_BEZIER_SEGMENTS,
  EDGE_BEZIER_SEGMENTS_MACRO,
  EDGE_BEZIER_VERTS,
  EDGE_BEZIER_VERTS_MACRO,
  applyGalaxiaEstelarLayout,
  applyVisualPalette,
  clampAdditiveEnergy,
  computeGalaxySemanticFidelity,
  computeOklchPalette,
  createDeterministicRng,
  getBlackHoleThemeConfig,
  getVisualPalette,
  isNonPastelRgb,
  lerpRgb,
  reinhardToneMap,
  acesToneMap,
  runHierarchicalLeiden,
  runRecursiveLeidenSplit,
  sampleCoreToThreadGradient,
  type VisualThemeId,
} from '../../packages/core-graph/src/index.ts';

describe('defaults afinados del preset verificado', () => {
  it('arranca en frío con el preset visual y físico bloqueado', () => {
    assert.equal(DEFAULT_FILTER_STATE.lensMode, 'topics');
    assert.equal(DEFAULT_WEIGHT_PARAMS.deltaTag, 0.65);
    assert.equal(DEFAULT_TOPOLOGY_CONFIG.ka, 0.80);
    assert.equal(DEFAULT_TOPOLOGY_CONFIG.kr, 60.0);
    assert.equal(DEFAULT_TOPOLOGY_CONFIG.gamma1, 2.00);
    assert.equal(DEFAULT_TOPOLOGY_CONFIG.gamma0, 2.25);
    assert.equal(DEFAULT_TOPOLOGY_CONFIG.thetaCold, 1.35);
    assert.equal(DEFAULT_TOPOLOGY_CONFIG.ktax, 0.030);
    assert.equal(DEFAULT_TOPOLOGY_CONFIG.layoutMode, 'organic');
    assert.equal(DEFAULT_FILTER_STATE.minEdgeWeight, 0.00);
    assert.equal(DEFAULT_FILTER_STATE.edgeBudget, 1.00);
    assert.equal(DEFAULT_THEME_CONFIG.backgroundColorHex, '#000000');
    assert.equal(DEFAULT_THEME_CONFIG.sphereStyle, 1);
    assert.equal(DEFAULT_THEME_CONFIG.colorPalette, 'cosmic');
    assert.equal(DEFAULT_THEME_CONFIG.useAdditiveBlending, true);
    assert.equal(DEFAULT_THEME_CONFIG.edgeWidth, 1.18);
    assert.equal(DEFAULT_THEME_CONFIG.baseDpr, 2.0);
    assert.equal(DEFAULT_THEME_CONFIG.galaxiaEstelar ?? false, false);
  });
});

describe('hilos Bézier de alta resolución', () => {
  it('usa 24 segmentos Meso/Micro (50 vértices) y 16 en Macro (34 vértices)', () => {
    assert.equal(EDGE_BEZIER_SEGMENTS, 24);
    assert.equal(EDGE_BEZIER_VERTS, 50);
    assert.equal(EDGE_BEZIER_SEGMENTS_MACRO, 16);
    assert.equal(EDGE_BEZIER_VERTS_MACRO, 34);
  });
});

describe('utilidades HDR y gradiente núcleo→hilo', () => {
  it('mapea exposición Reinhard/ACES sin saturar a blanco', () => {
    assert.equal(reinhardToneMap(0, 1), 0);
    const hot = reinhardToneMap(8, 1.15);
    assert.ok(hot < 1, `reinhard=${hot}`);
    assert.ok(hot > 0.7, `reinhard=${hot}`);
    const aces = acesToneMap(12);
    assert.ok(aces <= 1 && aces > 0.85, `aces=${aces}`);
    const clamped = clampAdditiveEnergy([1.8, 1.6, 1.4], 1.05);
    const energy = clamped[0] + clamped[1] + clamped[2];
    assert.ok(energy <= 1.05 + 1e-6, `energy=${energy}`);
    assert.ok(clamped[0] > clamped[2]);
  });

  it('interpola un gradiente núcleo→hilo continuo', () => {
    const core: [number, number, number] = [0.95, 0.82, 0.22];
    const thread: [number, number, number] = [0.12, 0.42, 0.92];
    const mid = sampleCoreToThreadGradient(core, thread, 0.5);
    const start = sampleCoreToThreadGradient(core, thread, 0);
    const end = sampleCoreToThreadGradient(core, thread, 1);
    assert.deepEqual(start, core);
    assert.deepEqual(end, thread);
    assert.ok(Math.abs(mid[0] - lerpRgb(core, thread, 0.5)[0]) < 1e-6);
    assert.ok(mid[0] < core[0] && mid[2] > core[2]);
  });
});

describe('paletas Cósmica / Metálica no pastel', () => {
  it('expone paletas saturadas y aplica colores a 16 slots', () => {
    for (const id of ['cosmic', 'metallic'] as VisualThemeId[]) {
      const palette = getVisualPalette(id);
      assert.equal(palette.length, 16);
      for (let i = 0; i < 15; i++) {
        const c = palette[i]!;
        assert.equal(isNonPastelRgb(c), true, `${id}[${i}]=${c.join(',')}`);
      }
    }
    const rgb = new Float32Array(16 * 3);
    applyVisualPalette(rgb, 'cosmic');
    assert.ok(rgb[0]! + rgb[1]! + rgb[2]! > 0.4);
    const metallic = getVisualPalette('metallic');
    const cosmic = getVisualPalette('cosmic');
    assert.notDeepEqual(metallic[0], cosmic[0]);
  });
});

describe('tema Agujeros Negros', () => {
  it('define núcleos oscuros, halo nítido y orden de render determinista', () => {
    const cfg = getBlackHoleThemeConfig();
    assert.equal(cfg.id, 'blackhole');
    assert.ok(cfg.coreRgb[0] < 0.08 && cfg.coreRgb[1] < 0.08 && cfg.coreRgb[2] < 0.1);
    assert.ok(cfg.haloIntensity >= 1.1);
    assert.ok(cfg.depthBias > 0);
    assert.deepEqual(cfg.renderOrder, ['threads', 'halos', 'cores', 'hubs']);
    assert.equal(cfg.depthWriteCores, true);
    assert.equal(cfg.depthWriteHalos, false);
    assert.equal(cfg.depthTestThreads, true);
    const palette = getVisualPalette('blackhole');
    assert.equal(palette.length, 16);
    for (let i = 0; i < 15; i++) {
      assert.equal(isNonPastelRgb(palette[i]!), true);
    }
  });
});

describe('Leiden recursivo determinista', () => {
  it('parte comunidades sobredimensionadas y es reproducible', () => {
    const graph = buildOversizedCommunityGraph();
    const baseIds = new Uint32Array(graph.nodeCount);
    const groups = [36, 12, 10, 8];
    let cursor = 0;
    for (let g = 0; g < groups.length; g++) {
      for (let i = 0; i < groups[g]!; i++) baseIds[cursor++] = g;
    }
    const splitA = runRecursiveLeidenSplit(
      graph.nodeCount,
      graph.offsets,
      graph.neighbors,
      graph.weights,
      baseIds,
      4,
      { seed: 4242, maxClusters: 14, oversizedFraction: 0.28, gamma: 1.35 },
    );
    const splitB = runRecursiveLeidenSplit(
      graph.nodeCount,
      graph.offsets,
      graph.neighbors,
      graph.weights,
      baseIds,
      4,
      { seed: 4242, maxClusters: 14, oversizedFraction: 0.28, gamma: 1.35 },
    );

    assert.deepEqual(Array.from(splitA.clusterL1), Array.from(splitB.clusterL1));
    assert.equal(splitA.countL1, splitB.countL1);
    assert.ok(splitA.countL1 > 4, `split=${splitA.countL1} base=4`);
    assert.ok(splitA.splitCount >= 1, `splitCount=${splitA.splitCount}`);
    assert.ok(splitA.countL1 <= 14);

    const sizes = new Uint32Array(splitA.countL1);
    for (let i = 0; i < graph.nodeCount; i++) {
      sizes[splitA.clusterL1[i]!] = sizes[splitA.clusterL1[i]!]! + 1;
    }
    const maxShare = Math.max(...Array.from(sizes)) / graph.nodeCount;
    assert.ok(maxShare < 0.42, `maxShare=${maxShare}`);
  });

  it('parte un campo fusionado aunque L1 ya ocupe 14 slots', () => {
    const graph = buildFourteenSlotOversizedGraph();
    const baseIds = new Uint32Array(graph.nodeCount);
    // 13 comunidades pequeñas + 1 campo fusionado enorme (slot 13)
    for (let i = 0; i < graph.nodeCount; i++) {
      baseIds[i] = i < 48 ? 13 : 1 + ((i - 48) % 13);
    }
    const split = runRecursiveLeidenSplit(
      graph.nodeCount,
      graph.offsets,
      graph.neighbors,
      graph.weights,
      baseIds,
      14,
      { seed: 77, maxClusters: 14, oversizedFraction: 0.28, gamma: 1.35 },
    );
    assert.ok(split.splitCount >= 1, `splitCount=${split.splitCount}`);
    const sizes = new Uint32Array(split.countL1);
    for (let i = 0; i < graph.nodeCount; i++) {
      sizes[split.clusterL1[i]!] = sizes[split.clusterL1[i]!]! + 1;
    }
    const maxShare = Math.max(...Array.from(sizes)) / graph.nodeCount;
    assert.ok(maxShare < 0.40, `maxShare=${maxShare}`);
  });
});

describe('Galaxia Estelar con coherencia semántica', () => {
  it('es aditiva, no muta el layout físico y alcanza Spearman ρ ≥ 0.50', () => {
    const fixture = buildClusteredLayoutFixture();
    const original = new Float32Array(fixture.positions);
    const galaxy = new Float32Array(fixture.positions.length);

    applyGalaxiaEstelarLayout({
      nodeCount: fixture.nodeCount,
      positions: fixture.positions,
      clusterIds: fixture.clusterIds,
      clusterCount: fixture.clusterCount,
      outPositions: galaxy,
    });

    assert.deepEqual(Array.from(fixture.positions), Array.from(original));

    let moved = 0;
    for (let i = 0; i < galaxy.length; i++) {
      if (Math.abs(galaxy[i]! - original[i]!) > 1e-4) moved++;
    }
    assert.ok(moved > fixture.nodeCount, `moved=${moved}`);

    const rho = computeGalaxySemanticFidelity({
      nodeCount: fixture.nodeCount,
      positions: galaxy,
      clusterIds: fixture.clusterIds,
      edgeSources: fixture.edgeSources,
      edgeTargets: fixture.edgeTargets,
      edgeWeights: fixture.edgeWeights,
    });
    assert.ok(rho >= 0.50, `spearman rho=${rho}`);

    const rhoOrig = computeGalaxySemanticFidelity({
      nodeCount: fixture.nodeCount,
      positions: original,
      clusterIds: fixture.clusterIds,
      edgeSources: fixture.edgeSources,
      edgeTargets: fixture.edgeTargets,
      edgeWeights: fixture.edgeWeights,
    });
    assert.ok(rhoOrig >= 0.50, `original rho=${rhoOrig}`);
  });
});

describe('paleta OKLCH de Fase 1 sigue operativa', () => {
  it('reserva el slot 15 y colorea comunidades Leiden', () => {
    const graph = buildOversizedCommunityGraph();
    const leiden = runHierarchicalLeiden(
      graph.nodeCount,
      graph.offsets,
      graph.neighbors,
      graph.weights,
      1.60,
      1.60,
      7,
      14,
    );
    const palette = computeOklchPalette(
      leiden.countL1,
      graph.nodeCount,
      leiden.clusterL1,
      graph.offsets,
      graph.neighbors,
      graph.weights,
    );
    assert.equal(palette.length, 48);
    assert.ok(palette[15 * 3]! + palette[15 * 3 + 1]! + palette[15 * 3 + 2]! > 0.5);
  });
});

function buildOversizedCommunityGraph(): {
  nodeCount: number;
  offsets: Uint32Array;
  neighbors: Uint32Array;
  weights: Float32Array;
} {
  const groups = [36, 12, 10, 8];
  const nodeCount = groups.reduce((a, b) => a + b, 0);
  const adj: Array<Array<{ v: number; w: number }>> = Array.from({ length: nodeCount }, () => []);
  const rng = createDeterministicRng(99);

  let cursor = 0;
  const ranges: Array<[number, number]> = [];
  for (const size of groups) {
    ranges.push([cursor, cursor + size]);
    cursor += size;
  }

  const addEdge = (a: number, b: number, w: number): void => {
    if (a === b) return;
    adj[a]!.push({ v: b, w });
    adj[b]!.push({ v: a, w });
  };

  // Comunidad 0 enorme con 3 subnúcleos densos débilmente unidos
  const [g0s, g0e] = ranges[0]!;
  const sub = Math.floor((g0e - g0s) / 3);
  for (let s = 0; s < 3; s++) {
    const a0 = g0s + s * sub;
    const a1 = s === 2 ? g0e : a0 + sub;
    for (let i = a0; i < a1; i++) {
      for (let j = i + 1; j < a1; j++) {
        if (rng() < 0.55) addEdge(i, j, 0.82 + rng() * 0.15);
      }
    }
  }
  for (let s = 0; s < 2; s++) {
    const a = g0s + s * sub + 1;
    const b = g0s + (s + 1) * sub + 1;
    addEdge(a, b, 0.18);
  }

  for (let g = 1; g < ranges.length; g++) {
    const [s, e] = ranges[g]!;
    for (let i = s; i < e; i++) {
      for (let j = i + 1; j < e; j++) {
        if (rng() < 0.62) addEdge(i, j, 0.78 + rng() * 0.18);
      }
    }
    addEdge(s, g0s + g, 0.08);
  }

  return csrFromAdj(adj);
}

function buildFourteenSlotOversizedGraph(): {
  nodeCount: number;
  offsets: Uint32Array;
  neighbors: Uint32Array;
  weights: Float32Array;
} {
  const nodeCount = 48 + 13 * 6;
  const adj: Array<Array<{ v: number; w: number }>> = Array.from({ length: nodeCount }, () => []);
  const rng = createDeterministicRng(123);
  const addEdge = (a: number, b: number, w: number): void => {
    if (a === b) return;
    adj[a]!.push({ v: b, w });
    adj[b]!.push({ v: a, w });
  };
  const sub = 16;
  for (let s = 0; s < 3; s++) {
    const a0 = s * sub;
    const a1 = a0 + sub;
    for (let i = a0; i < a1; i++) {
      for (let j = i + 1; j < a1; j++) {
        if (rng() < 0.58) addEdge(i, j, 0.84);
      }
    }
  }
  addEdge(1, 17, 0.16);
  addEdge(17, 33, 0.16);
  for (let g = 0; g < 13; g++) {
    const s = 48 + g * 6;
    for (let i = s; i < s + 6; i++) {
      for (let j = i + 1; j < s + 6; j++) addEdge(i, j, 0.8);
    }
  }
  return csrFromAdj(adj);
}

function buildClusteredLayoutFixture(): {
  nodeCount: number;
  clusterCount: number;
  positions: Float32Array;
  clusterIds: Uint32Array;
  edgeSources: Uint32Array;
  edgeTargets: Uint32Array;
  edgeWeights: Float32Array;
} {
  const clusterCount = 6;
  const per = 18;
  const nodeCount = clusterCount * per;
  const positions = new Float32Array(nodeCount * 3);
  const clusterIds = new Uint32Array(nodeCount);
  const src: number[] = [];
  const dst: number[] = [];
  const wts: number[] = [];
  const rng = createDeterministicRng(2026);

  for (let c = 0; c < clusterCount; c++) {
    const ang = (c / clusterCount) * Math.PI * 2;
    const cx = Math.cos(ang) * 48;
    const cy = Math.sin(ang) * 48;
    const cz = (c % 2 === 0 ? 1 : -1) * 10;
    for (let i = 0; i < per; i++) {
      const idx = c * per + i;
      clusterIds[idx] = c;
      positions[idx * 3] = cx + (rng() - 0.5) * 10;
      positions[idx * 3 + 1] = cy + (rng() - 0.5) * 10;
      positions[idx * 3 + 2] = cz + (rng() - 0.5) * 8;
      if (i > 0) {
        src.push(idx - 1);
        dst.push(idx);
        wts.push(0.86);
      }
      if (i > 2) {
        src.push(c * per);
        dst.push(idx);
        wts.push(0.74);
      }
    }
    const next = ((c + 1) % clusterCount) * per;
    src.push(c * per);
    dst.push(next);
    wts.push(0.22);
  }

  return {
    nodeCount,
    clusterCount,
    positions,
    clusterIds,
    edgeSources: Uint32Array.from(src),
    edgeTargets: Uint32Array.from(dst),
    edgeWeights: Float32Array.from(wts),
  };
}

function csrFromAdj(adj: Array<Array<{ v: number; w: number }>>): {
  nodeCount: number;
  offsets: Uint32Array;
  neighbors: Uint32Array;
  weights: Float32Array;
} {
  const nodeCount = adj.length;
  const offsets = new Uint32Array(nodeCount + 1);
  let m = 0;
  for (let i = 0; i < nodeCount; i++) {
    offsets[i] = m;
    m += adj[i]!.length;
  }
  offsets[nodeCount] = m;
  const neighbors = new Uint32Array(m);
  const weights = new Float32Array(m);
  for (let i = 0; i < nodeCount; i++) {
    let k = offsets[i]!;
    for (const e of adj[i]!) {
      neighbors[k] = e.v;
      weights[k] = e.w;
      k++;
    }
  }
  return { nodeCount, offsets, neighbors, weights };
}
