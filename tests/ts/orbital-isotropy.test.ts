import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_SIM_SEED,
  DEFAULT_TOPOLOGY_CONFIG,
  EdgeKindFlag,
  FlatOctreePool,
  NodeFlag,
  buildCsrAndMasses,
  fillDeterministicSpherePositions,
  stepLinLogPhysics,
  updateClusterCentroids,
  type LinLogSimulationState,
  type TopologySimConfig,
} from '../../packages/core-graph/src/index.ts';

interface SynthLayout {
  nodeCount: number;
  countL1: number;
  clusterL1: Uint32Array;
  clusterL0: Uint32Array;
  flags: Uint8Array;
  edgeSources: Uint32Array;
  edgeTargets: Uint32Array;
  edgeWeights: Float32Array;
  edgeKindFlags: Uint8Array;
  masses: Float32Array;
  fullCsr: ReturnType<typeof buildCsrAndMasses>['full'];
}

function buildThreeMegaGraph(): SynthLayout {
  const sizes = [90, 84, 78, 28, 24, 20, 18];
  const nodeCount = sizes.reduce((a, b) => a + b, 0);
  const clusterL1 = new Uint32Array(nodeCount);
  const clusterL0 = new Uint32Array(nodeCount);
  const starts: number[] = [];
  let cursor = 0;
  for (let c = 0; c < sizes.length; c++) {
    starts.push(cursor);
    for (let k = 0; k < sizes[c]!; k++) {
      clusterL1[cursor] = c;
      clusterL0[cursor] = c;
      cursor++;
    }
  }

  const src: number[] = [];
  const dst: number[] = [];
  const w: number[] = [];
  for (let c = 0; c < sizes.length; c++) {
    const s = starts[c]!;
    const sz = sizes[c]!;
    // Hub-and-spoke: con k_tax alto el hub masivo no debe salir disparado por el rayo radial.
    for (let i = 1; i < sz; i++) {
      src.push(s);
      dst.push(s + i);
      w.push(0.72);
    }
    for (let i = 1; i < sz - 1; i++) {
      src.push(s + i);
      dst.push(s + i + 1);
      w.push(0.28);
    }
  }
  for (let a = 0; a < 3; a++) {
    src.push(starts[a]!);
    dst.push(starts[(a + 1) % 3]!);
    w.push(0.20);
  }
  for (let c = 3; c < sizes.length; c++) {
    src.push(starts[c]!);
    dst.push(starts[c % 3]!);
    w.push(0.16);
  }

  const flags = new Uint8Array(nodeCount);
  const info = new Float32Array(nodeCount);
  for (let c = 0; c < sizes.length; c++) {
    flags[starts[c]!] = NodeFlag.HUB;
  }
  for (let i = 0; i < nodeCount; i++) info[i] = (flags[i]! & NodeFlag.HUB) !== 0 ? 0.9 : 0.35;

  const edgeSources = Uint32Array.from(src);
  const edgeTargets = Uint32Array.from(dst);
  const edgeWeights = Float32Array.from(w);
  const edgeKindFlags = new Uint8Array(src.length).fill(EdgeKindFlag.EXPLICIT_LINK);
  const csr = buildCsrAndMasses(nodeCount, edgeSources, edgeTargets, edgeWeights, edgeKindFlags, flags, info);
  return {
    nodeCount,
    countL1: sizes.length,
    clusterL1,
    clusterL0,
    flags,
    edgeSources,
    edgeTargets,
    edgeWeights,
    edgeKindFlags,
    masses: csr.masses,
    fullCsr: csr.full,
  };
}

function makeState(g: SynthLayout, config: TopologySimConfig): LinLogSimulationState {
  const positions = new Float32Array(g.nodeCount * 3);
  fillDeterministicSpherePositions(positions, g.flags, g.nodeCount, DEFAULT_SIM_SEED);
  const centroidsL1 = new Float32Array(16 * 3);
  const centroidsL0 = new Float32Array(g.countL1 * 3);
  const { vaultCenter } = updateClusterCentroids(
    g.nodeCount,
    positions,
    g.flags,
    g.clusterL1,
    g.clusterL0,
    g.countL1,
    g.countL1,
    centroidsL1,
    centroidsL0,
  );
  return {
    nodeCount: g.nodeCount,
    realCount: g.nodeCount,
    edgeCount: g.edgeSources.length,
    countL1: g.countL1,
    countL0: g.countL1,
    positions,
    anchorPositions: new Float32Array(positions),
    forces: new Float32Array(g.nodeCount * 3),
    prevForces: new Float32Array(g.nodeCount * 3),
    masses: g.masses,
    temperatures: new Float32Array(g.nodeCount).fill(1),
    nodeFlags: g.flags,
    edgeSources: g.edgeSources,
    edgeTargets: g.edgeTargets,
    edgeWeights: g.edgeWeights,
    edgeKindFlags: g.edgeKindFlags,
    clusterL1: g.clusterL1,
    clusterL0: g.clusterL0,
    centroidsL1,
    centroidsL0,
    vaultCenter,
    fullCsr: g.fullCsr,
    octree: new FlatOctreePool(Math.max(2048, g.nodeCount * 4)),
    config,
    globalSpeed: 0.8,
    tick: 0,
    maxTicks: 220,
    calmTicks: 0,
    isIncremental: false,
    state: 'running',
  };
}

function runUntilSettled(st: LinLogSimulationState, ticks = 220): void {
  for (let t = 0; t < ticks; t++) stepLinLogPhysics(st);
}

function percentileSpan(values: number[]): number {
  const sorted = values.slice().sort((a, b) => a - b);
  const lo = sorted[Math.floor((sorted.length - 1) * 0.05)]!;
  const hi = sorted[Math.floor((sorted.length - 1) * 0.95)]!;
  return hi - lo;
}

function maxRadialElongation(st: LinLogSimulationState): number {
  const { positions, clusterL1, countL1, vaultCenter, nodeCount } = st;
  const [vcX, vcY, vcZ] = vaultCenter;
  let maxRatio = 0;
  for (let c = 0; c < countL1; c++) {
    let n = 0;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (let i = 0; i < nodeCount; i++) {
      if (clusterL1[i] !== c) continue;
      cx += positions[i * 3]!;
      cy += positions[i * 3 + 1]!;
      cz += positions[i * 3 + 2]!;
      n++;
    }
    if (n < 12) continue;
    cx /= n;
    cy /= n;
    cz /= n;
    const rLen = Math.hypot(cx - vcX, cy - vcY, cz - vcZ) || 1;
    const ux = (cx - vcX) / rLen;
    const uy = (cy - vcY) / rLen;
    const uz = (cz - vcZ) / rLen;
    let rad2 = 0;
    let tan2 = 0;
    for (let i = 0; i < nodeCount; i++) {
      if (clusterL1[i] !== c) continue;
      const dx = positions[i * 3]! - cx;
      const dy = positions[i * 3 + 1]! - cy;
      const dz = positions[i * 3 + 2]! - cz;
      const rad = dx * ux + dy * uy + dz * uz;
      rad2 += rad * rad;
      tan2 += (dx - rad * ux) ** 2 + (dy - rad * uy) ** 2 + (dz - rad * uz) ** 2;
    }
    const stdRad = Math.sqrt(rad2 / n);
    const stdTan = Math.sqrt(tan2 / n);
    maxRatio = Math.max(maxRatio, stdRad / Math.max(1e-6, stdTan));
  }
  return maxRatio;
}

function boundingRadius(st: LinLogSimulationState): number {
  const [vcX, vcY, vcZ] = st.vaultCenter;
  let maxR = 0;
  for (let i = 0; i < st.nodeCount; i++) {
    const r = Math.hypot(
      st.positions[i * 3]! - vcX,
      st.positions[i * 3 + 1]! - vcY,
      st.positions[i * 3 + 2]! - vcZ,
    );
    if (r > maxR) maxR = r;
  }
  return maxR;
}

function minInterClusterSeparation(st: LinLogSimulationState): number {
  let minD = Infinity;
  for (let a = 0; a < st.countL1; a++) {
    const ax = st.centroidsL1[a * 3]!;
    const ay = st.centroidsL1[a * 3 + 1]!;
    const az = st.centroidsL1[a * 3 + 2]!;
    for (let b = a + 1; b < st.countL1; b++) {
      const d = Math.hypot(
        ax - st.centroidsL1[b * 3]!,
        ay - st.centroidsL1[b * 3 + 1]!,
        az - st.centroidsL1[b * 3 + 2]!,
      );
      if (d < minD) minD = d;
    }
  }
  return minD;
}

function buildFourKGraph(): SynthLayout {
  const sizes = [720, 680, 640, 520, 480, 420, 310, 230];
  const nodeCount = sizes.reduce((a, b) => a + b, 0);
  const clusterL1 = new Uint32Array(nodeCount);
  const clusterL0 = new Uint32Array(nodeCount);
  const starts: number[] = [];
  let cursor = 0;
  for (let c = 0; c < sizes.length; c++) {
    starts.push(cursor);
    for (let k = 0; k < sizes[c]!; k++) {
      clusterL1[cursor] = c;
      clusterL0[cursor] = c;
      cursor++;
    }
  }

  const src: number[] = [];
  const dst: number[] = [];
  const w: number[] = [];
  for (let c = 0; c < sizes.length; c++) {
    const s = starts[c]!;
    const sz = sizes[c]!;
    for (let i = 1; i < sz; i++) {
      src.push(s);
      dst.push(s + i);
      w.push(0.72);
    }
    for (let i = 1; i < sz - 1; i += 3) {
      src.push(s + i);
      dst.push(s + i + 1);
      w.push(0.28);
    }
  }
  for (let a = 0; a < 4; a++) {
    src.push(starts[a]!);
    dst.push(starts[(a + 1) % 4]!);
    w.push(0.20);
  }
  for (let c = 4; c < sizes.length; c++) {
    src.push(starts[c]!);
    dst.push(starts[c % 4]!);
    w.push(0.16);
  }

  const flags = new Uint8Array(nodeCount);
  const info = new Float32Array(nodeCount);
  for (let c = 0; c < sizes.length; c++) {
    flags[starts[c]!] = NodeFlag.HUB;
  }
  for (let i = 0; i < nodeCount; i++) info[i] = (flags[i]! & NodeFlag.HUB) !== 0 ? 0.9 : 0.35;

  const edgeSources = Uint32Array.from(src);
  const edgeTargets = Uint32Array.from(dst);
  const edgeWeights = Float32Array.from(w);
  const edgeKindFlags = new Uint8Array(src.length).fill(EdgeKindFlag.EXPLICIT_LINK);
  const csr = buildCsrAndMasses(nodeCount, edgeSources, edgeTargets, edgeWeights, edgeKindFlags, flags, info);
  return {
    nodeCount,
    countL1: sizes.length,
    clusterL1,
    clusterL0,
    flags,
    edgeSources,
    edgeTargets,
    edgeWeights,
    edgeKindFlags,
    masses: csr.masses,
    fullCsr: csr.full,
  };
}

function axisBalance(st: LinLogSimulationState): { spanX: number; spanY: number; spanZ: number; ratio: number } {
  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  for (let i = 0; i < st.nodeCount; i++) {
    xs.push(st.positions[i * 3]!);
    ys.push(st.positions[i * 3 + 1]!);
    zs.push(st.positions[i * 3 + 2]!);
  }
  const spanX = percentileSpan(xs);
  const spanY = percentileSpan(ys);
  const spanZ = percentileSpan(zs);
  const ratio = Math.max(spanX, spanY, spanZ) / Math.max(1e-6, Math.min(spanX, spanY, spanZ));
  return { spanX, spanY, spanZ, ratio };
}

describe('Zonificación k_tax isotrópica y cáscara orbital 3D fija', () => {
  it('con ka=2.50, kr=25.5, k_tax=0.120 las comunidades quedan esféricas y el layout no se aplasta', () => {
    const g = buildThreeMegaGraph();
    const st = makeState(g, { ...DEFAULT_TOPOLOGY_CONFIG, ka: 2.50, kr: 25.5, ktax: 0.120 });
    runUntilSettled(st);

    const elong = maxRadialElongation(st);
    const axes = axisBalance(st);
    assert.ok(
      elong <= 1.65,
      `elongación radial máxima stdRad/stdTan=${elong.toFixed(3)} debe permanecer ≤ 1.65 (esferas, no pinceles)`,
    );
    assert.ok(
      axes.ratio <= 1.75,
      `balance de ejes maxSpan/minSpan=${axes.ratio.toFixed(3)} (X=${axes.spanX.toFixed(1)}, Y=${axes.spanY.toFixed(1)}, Z=${axes.spanZ.toFixed(1)}) no debe colapsar a pancake`,
    );
    for (let i = 0; i < st.positions.length; i++) {
      assert.equal(Number.isFinite(st.positions[i]!), true);
    }
  });

  it('con ka=2.50, kr=25.5, k_tax=0.120 un grafo de ~4k nodos no colapsa el radio envolvente ni fusiona comunidades', () => {
    const g = buildFourKGraph();
    assert.ok(g.nodeCount >= 3900 && g.nodeCount <= 4100, `n=${g.nodeCount} debe rondar 4k`);
    const st = makeState(g, { ...DEFAULT_TOPOLOGY_CONFIG, ka: 2.50, kr: 25.5, ktax: 0.120 });
    st.maxTicks = 220;
    runUntilSettled(st, 220);

    const elong = maxRadialElongation(st);
    const axes = axisBalance(st);
    const boundR = boundingRadius(st);
    const sep = minInterClusterSeparation(st);
    assert.ok(
      elong <= 1.65,
      `elongación radial máxima stdRad/stdTan=${elong.toFixed(3)} debe permanecer ≤ 1.65`,
    );
    assert.ok(
      axes.ratio <= 1.75,
      `balance de ejes maxSpan/minSpan=${axes.ratio.toFixed(3)} (X=${axes.spanX.toFixed(1)}, Y=${axes.spanY.toFixed(1)}, Z=${axes.spanZ.toFixed(1)})`,
    );
    assert.ok(
      boundR >= 260,
      `radio envolvente=${boundR.toFixed(1)} no debe colapsar por debajo de ~260–300 en un grafo ~4k`,
    );
    assert.ok(
      boundR <= 520,
      `radio envolvente=${boundR.toFixed(1)} no debe dispararse fuera de la escala de layout`,
    );
    assert.ok(
      sep >= 48,
      `separación inter-cluster mínima=${sep.toFixed(1)} debe conservar comunidades separadas`,
    );
    for (let i = 0; i < st.positions.length; i++) {
      assert.equal(Number.isFinite(st.positions[i]!), true);
    }
  });

  it('arranque en frío y re-simulación tibia con semilla 202610 coinciden bit a bit bajo zonificación agresiva', () => {
    assert.equal(DEFAULT_SIM_SEED, 202610);
    const g = buildThreeMegaGraph();
    const config = { ...DEFAULT_TOPOLOGY_CONFIG, ka: 2.50, kr: 25.5, ktax: 0.120 };

    const cold = makeState(g, config);
    runUntilSettled(cold, 80);
    const coldSnapshot = new Float32Array(cold.positions);

    const warm = makeState(g, config);
    runUntilSettled(warm, 40);
    fillDeterministicSpherePositions(warm.positions, warm.nodeFlags, warm.nodeCount, DEFAULT_SIM_SEED);
    warm.temperatures.fill(1);
    warm.anchorPositions.set(warm.positions);
    warm.forces.fill(0);
    warm.prevForces.fill(0);
    const { vaultCenter } = updateClusterCentroids(
      warm.nodeCount,
      warm.positions,
      warm.nodeFlags,
      warm.clusterL1,
      warm.clusterL0,
      warm.countL1,
      warm.countL0,
      warm.centroidsL1,
      warm.centroidsL0,
    );
    warm.vaultCenter = vaultCenter;
    warm.globalSpeed = 0.8;
    warm.tick = 0;
    warm.calmTicks = 0;
    warm.state = 'running';
    runUntilSettled(warm, 80);

    for (let i = 0; i < coldSnapshot.length; i++) {
      assert.equal(warm.positions[i], coldSnapshot[i], `pos[${i}] difiere entre cold y warm`);
    }
  });
});

function buildMixedLargeSmallGraph(): SynthLayout {
  const sizes = [180, 160, 150, 36, 28, 22];
  const nodeCount = sizes.reduce((a, b) => a + b, 0);
  const clusterL1 = new Uint32Array(nodeCount);
  const clusterL0 = new Uint32Array(nodeCount);
  const starts: number[] = [];
  let cursor = 0;
  for (let c = 0; c < sizes.length; c++) {
    starts.push(cursor);
    for (let k = 0; k < sizes[c]!; k++) {
      clusterL1[cursor] = c;
      clusterL0[cursor] = c;
      cursor++;
    }
  }
  const src: number[] = [];
  const dst: number[] = [];
  const w: number[] = [];
  for (let c = 0; c < sizes.length; c++) {
    const s = starts[c]!;
    const sz = sizes[c]!;
    for (let i = 1; i < sz; i++) {
      src.push(s);
      dst.push(s + i);
      w.push(0.72);
    }
  }
  for (let a = 0; a < 3; a++) {
    src.push(starts[a]!);
    dst.push(starts[(a + 1) % 3]!);
    w.push(0.20);
  }
  for (let c = 3; c < sizes.length; c++) {
    src.push(starts[c]!);
    dst.push(starts[c % 3]!);
    w.push(0.18);
    src.push(starts[c]! + 1);
    dst.push(starts[(c + 1) % 3]!);
    w.push(0.14);
  }
  const flags = new Uint8Array(nodeCount);
  const info = new Float32Array(nodeCount);
  for (let c = 0; c < sizes.length; c++) flags[starts[c]!] = NodeFlag.HUB;
  for (let i = 0; i < nodeCount; i++) info[i] = (flags[i]! & NodeFlag.HUB) !== 0 ? 0.9 : 0.35;
  const edgeSources = Uint32Array.from(src);
  const edgeTargets = Uint32Array.from(dst);
  const edgeWeights = Float32Array.from(w);
  const edgeKindFlags = new Uint8Array(src.length).fill(EdgeKindFlag.EXPLICIT_LINK);
  const csr = buildCsrAndMasses(nodeCount, edgeSources, edgeTargets, edgeWeights, edgeKindFlags, flags, info);
  return {
    nodeCount,
    countL1: sizes.length,
    clusterL1,
    clusterL0,
    flags,
    edgeSources,
    edgeTargets,
    edgeWeights,
    edgeKindFlags,
    masses: csr.masses,
    fullCsr: csr.full,
  };
}

function clusterMeanRadii(st: LinLogSimulationState, largeMax = 2): { meanLarge: number; meanSmall: number } {
  const [vcX, vcY, vcZ] = st.vaultCenter;
  let largeSum = 0;
  let largeN = 0;
  let smallSum = 0;
  let smallN = 0;
  for (let c = 0; c < st.countL1; c++) {
    const r = Math.hypot(
      st.centroidsL1[c * 3]! - vcX,
      st.centroidsL1[c * 3 + 1]! - vcY,
      st.centroidsL1[c * 3 + 2]! - vcZ,
    );
    if (c <= largeMax) {
      largeSum += r;
      largeN++;
    } else {
      smallSum += r;
      smallN++;
    }
  }
  return { meanLarge: largeSum / Math.max(1, largeN), meanSmall: smallSum / Math.max(1, smallN) };
}

function clusterElongation(st: LinLogSimulationState, cluster: number): number {
  const { positions, clusterL1, vaultCenter, nodeCount } = st;
  const [vcX, vcY, vcZ] = vaultCenter;
  let n = 0;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (let i = 0; i < nodeCount; i++) {
    if (clusterL1[i] !== cluster) continue;
    cx += positions[i * 3]!;
    cy += positions[i * 3 + 1]!;
    cz += positions[i * 3 + 2]!;
    n++;
  }
  if (n < 8) return 0;
  cx /= n;
  cy /= n;
  cz /= n;
  const rLen = Math.hypot(cx - vcX, cy - vcY, cz - vcZ) || 1;
  const ux = (cx - vcX) / rLen;
  const uy = (cy - vcY) / rLen;
  const uz = (cz - vcZ) / rLen;
  let rad2 = 0;
  let tan2 = 0;
  for (let i = 0; i < nodeCount; i++) {
    if (clusterL1[i] !== cluster) continue;
    const dx = positions[i * 3]! - cx;
    const dy = positions[i * 3 + 1]! - cy;
    const dz = positions[i * 3 + 2]! - cz;
    const rad = dx * ux + dy * uy + dz * uz;
    rad2 += rad * rad;
    tan2 += (dx - rad * ux) ** 2 + (dy - rad * uy) ** 2 + (dz - rad * uz) ** 2;
  }
  return Math.sqrt(rad2 / n) / Math.max(1e-6, Math.sqrt(tan2 / n));
}

describe('Fase 4B · grupos pequeños intersticiales vs megaclusters', () => {
  it('con ka=2.50, kr=25.5, k_tax=0.120 los pequeños quedan dentro y esféricos', () => {
    const g = buildMixedLargeSmallGraph();
    const st = makeState(g, {
      ...DEFAULT_TOPOLOGY_CONFIG,
      ka: 2.50,
      kr: 25.5,
      ktax: 0.120,
      smallClusterRadialScale: 0.58,
      smallClusterCohesion: 1.55,
    });
    runUntilSettled(st, 220);
    const radii = clusterMeanRadii(st);
    assert.ok(
      radii.meanSmall < radii.meanLarge,
      `meanR_small=${radii.meanSmall.toFixed(2)} debe ser < meanR_large=${radii.meanLarge.toFixed(2)}`,
    );
    for (let c = 0; c < st.countL1; c++) {
      const elong = clusterElongation(st, c);
      assert.ok(elong <= 1.45, `cluster ${c} stdRad/stdTan=${elong.toFixed(3)} debe permanecer ≤ 1.45`);
    }
  });

  it('smallClusterRadialScale y smallClusterCohesion mueven y compactan a los pequeños con cold=warm', () => {
    const g = buildMixedLargeSmallGraph();
    const base = { ...DEFAULT_TOPOLOGY_CONFIG, ka: 2.50, kr: 25.5, ktax: 0.120 };
    const inward = makeState(g, { ...base, smallClusterRadialScale: 0.40, smallClusterCohesion: 2.10 });
    const outward = makeState(g, { ...base, smallClusterRadialScale: 1.05, smallClusterCohesion: 0.70 });
    runUntilSettled(inward, 200);
    runUntilSettled(outward, 200);
    const rIn = clusterMeanRadii(inward);
    const rOut = clusterMeanRadii(outward);
    assert.ok(
      rIn.meanSmall < rOut.meanSmall,
      `radialScale 0.40 (${rIn.meanSmall.toFixed(2)}) debe acercar más que 1.05 (${rOut.meanSmall.toFixed(2)})`,
    );

    const cold = makeState(g, { ...base, smallClusterRadialScale: 0.58, smallClusterCohesion: 1.55 });
    runUntilSettled(cold, 80);
    const snap = new Float32Array(cold.positions);
    const warm = makeState(g, { ...base, smallClusterRadialScale: 0.58, smallClusterCohesion: 1.55 });
    runUntilSettled(warm, 40);
    fillDeterministicSpherePositions(warm.positions, warm.nodeFlags, warm.nodeCount, DEFAULT_SIM_SEED);
    warm.temperatures.fill(1);
    warm.anchorPositions.set(warm.positions);
    warm.forces.fill(0);
    warm.prevForces.fill(0);
    const { vaultCenter } = updateClusterCentroids(
      warm.nodeCount,
      warm.positions,
      warm.nodeFlags,
      warm.clusterL1,
      warm.clusterL0,
      warm.countL1,
      warm.countL0,
      warm.centroidsL1,
      warm.centroidsL0,
    );
    warm.vaultCenter = vaultCenter;
    warm.globalSpeed = 0.8;
    warm.tick = 0;
    warm.calmTicks = 0;
    warm.state = 'running';
    runUntilSettled(warm, 80);
    for (let i = 0; i < snap.length; i++) {
      assert.equal(warm.positions[i], snap[i], `pos[${i}] cold≠warm`);
    }
  });
});
