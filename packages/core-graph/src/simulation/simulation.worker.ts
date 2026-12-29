import {
  DEFAULT_TOPOLOGY_CONFIG,
  NodeFlag,
  type TopologySimConfig,
  type Vec3Tuple,
} from '../types';
import { runTopologicalAudit } from './audit';
import { computeGalacticArmPlan } from './galactic';
import { computeHierarchicalEdgeBundling, updateClusterCentroids } from './heb';
import { createDeterministicRng, runHierarchicalLeiden } from './leiden';
import { stepLinLogPhysics, type LinLogSimulationState } from './linlog';
import { FlatOctreePool } from './octree';
import { computeOklchPalette } from './oklch';
import type { WorkerInboundMsg, WorkerOutboundMsg } from './protocol';
import { buildCsrAndMasses, computeBridgeScores, type RealAndFullCsr } from './weights';

interface WorkerScopeLike {
  onmessage: ((ev: MessageEvent<WorkerInboundMsg>) => void) | null;
  postMessage(message: WorkerOutboundMsg, transfer?: Transferable[]): void;
}

const workerScope = globalThis as unknown as WorkerScopeLike;

interface ActiveWorkerSim extends LinLogSimulationState {
  csrData: RealAndFullCsr;
  clusterColorsRgb: Float32Array;
  edgeControlPoints: Float32Array;
  nodeRadii: Float32Array;
  nodeBridgeScore: Float32Array;
  modularityQ: number;
  seed: number;
  paused: boolean;
  sparePositionBuffer: Float32Array | null;
}

let sim: ActiveWorkerSim | null = null;
let timerId: ReturnType<typeof setTimeout> | null = null;

function stopLoop(): void {
  if (timerId !== null) {
    clearTimeout(timerId);
    timerId = null;
  }
}

function sendCommunitiesAndHeb(active: ActiveWorkerSim): void {
  const clusterIdsL1 = new Uint32Array(active.clusterL1);
  const clusterIdsL0 = new Uint32Array(active.clusterL0);
  const clusterColorsRgb = new Float32Array(active.clusterColorsRgb);
  const clusterCentroids = new Float32Array(active.centroidsL1);
  const nodeMasses = new Float32Array(active.masses);
  const nodeRadii = new Float32Array(active.nodeRadii);
  const nodeBridgeScore = new Float32Array(active.nodeBridgeScore);

  workerScope.postMessage(
    {
      type: 'COMMUNITIES_READY',
      clusterIdsL1,
      clusterIdsL0,
      clusterColorsRgb,
      clusterCentroids,
      nodeMasses,
      nodeRadii,
      nodeBridgeScore,
      clusterCountL1: active.countL1,
      modularityQ: active.modularityQ,
    },
    [
      clusterIdsL1.buffer,
      clusterIdsL0.buffer,
      clusterColorsRgb.buffer,
      clusterCentroids.buffer,
      nodeMasses.buffer,
      nodeRadii.buffer,
      nodeBridgeScore.buffer,
    ],
  );

  const hebCopy = new Float32Array(active.edgeControlPoints);
  workerScope.postMessage(
    { type: 'HEB_READY', edgeControlPoints: hebCopy },
    [hebCopy.buffer],
  );
}

function emitAudit(active: ActiveWorkerSim): void {
  const report = runTopologicalAudit({
    nodeCount: active.nodeCount,
    realCount: active.realCount,
    realNodeIndices: active.csrData.realNodeIndices,
    realIndexMap: active.csrData.realIndexMap,
    positions: active.positions,
    masses: active.masses,
    nodeFlags: active.nodeFlags,
    realAdjOffsets: active.csrData.realOffsets,
    realAdjNeighbors: active.csrData.realNeighbors,
    realAdjWeights: active.csrData.realWeights,
    modularityQ: active.modularityQ,
    vaultCenter: active.vaultCenter,
    octree: active.octree,
  });
  workerScope.postMessage({ type: 'AUDIT_REPORT', report });
}

function runTick(): void {
  stopLoop();
  if (!sim || sim.paused || sim.state === 'settled') return;

  const { energy, maxDisp, state } = stepLinLogPhysics(sim);

  // Buffer ping-pong zero-copy: reutiliza `sparePositionBuffer` si el hilo principal ya lo devolvió
  const expectedLen = sim.positions.length;
  let posOut: Float32Array;
  if (
    sim.sparePositionBuffer &&
    sim.sparePositionBuffer.byteLength === expectedLen * 4
  ) {
    posOut = sim.sparePositionBuffer;
    sim.sparePositionBuffer = null;
    posOut.set(sim.positions);
  } else {
    posOut = new Float32Array(sim.positions);
  }

  const centOut = new Float32Array(sim.centroidsL1);
  const tempOut = new Float32Array(sim.temperatures);

  workerScope.postMessage(
    {
      type: 'FRAME_POSITIONS',
      positions: posOut,
      clusterCentroids: centOut,
      temperatures: tempOut,
      energy,
      maxDisp,
      tick: sim.tick,
      state,
    },
    [posOut.buffer, centOut.buffer, tempOut.buffer],
  );

  if (state === 'settled' || sim.tick % 8 === 0) {
    computeHierarchicalEdgeBundling(
      sim.edgeCount,
      sim.edgeSources,
      sim.edgeTargets,
      sim.edgeWeights,
      sim.edgeKindFlags,
      sim.positions,
      sim.clusterL1,
      sim.clusterL0,
      sim.centroidsL1,
      sim.centroidsL0,
      sim.vaultCenter,
      sim.edgeControlPoints,
      sim.config.layoutMode === 'galactic',
    );
    const hebOut = new Float32Array(sim.edgeControlPoints);
    workerScope.postMessage(
      { type: 'HEB_READY', edgeControlPoints: hebOut },
      [hebOut.buffer],
    );
  }

  if (state === 'settled') {
    emitAudit(sim);
    stopLoop();
  } else {
    timerId = setTimeout(runTick, 16);
  }
}

function runCommunitiesForActive(active: ActiveWorkerSim): void {
  const { csrData, nodeCount, nodeFlags, config, seed } = active;
  const leiden = runHierarchicalLeiden(
    csrData.realCount,
    csrData.realOffsets,
    csrData.realNeighbors,
    csrData.realWeights,
    config.gamma1,
    config.gamma0,
    seed + 1337,
    14,
  );

  const clusterL1 = new Uint32Array(nodeCount);
  const clusterL0 = new Uint32Array(nodeCount);
  clusterL1.fill(15);

  for (let rIdx = 0; rIdx < csrData.realCount; rIdx++) {
    const globalIdx = csrData.realNodeIndices[rIdx]!;
    clusterL1[globalIdx] = leiden.clusterL1[rIdx]!;
    clusterL0[globalIdx] = leiden.clusterL0[rIdx]!;
  }

  active.clusterL1 = clusterL1;
  active.clusterL0 = clusterL0;
  active.countL1 = leiden.countL1;
  active.countL0 = leiden.countL0;
  active.modularityQ = leiden.modularityQ;
  active.galacticPlan = computeGalacticArmPlan(
    leiden.countL1,
    leiden.countL0,
    csrData.realCount,
    csrData.realNodeIndices,
    clusterL1,
    clusterL0,
    csrData.realOffsets,
    csrData.realNeighbors,
    csrData.realWeights,
  );

  active.clusterColorsRgb = computeOklchPalette(
    leiden.countL1,
    csrData.realCount,
    leiden.clusterL1,
    csrData.realOffsets,
    csrData.realNeighbors,
    csrData.realWeights,
  );

  active.centroidsL1 = new Float32Array(16 * 3);
  active.centroidsL0 = new Float32Array(Math.max(1, leiden.countL0) * 3);
  const { vaultCenter } = updateClusterCentroids(
    nodeCount,
    active.positions,
    nodeFlags,
    clusterL1,
    clusterL0,
    leiden.countL1,
    leiden.countL0,
    active.centroidsL1,
    active.centroidsL0,
  );
  active.vaultCenter = vaultCenter;

  computeBridgeScores(
    nodeCount,
    csrData.full,
    clusterL1,
    nodeFlags,
    active.nodeBridgeScore,
  );

  computeHierarchicalEdgeBundling(
    active.edgeCount,
    active.edgeSources,
    active.edgeTargets,
    active.edgeWeights,
    active.edgeKindFlags,
    active.positions,
    clusterL1,
    clusterL0,
    active.centroidsL1,
    active.centroidsL0,
    vaultCenter,
    active.edgeControlPoints,
    active.config.layoutMode === 'galactic',
  );
}

function handleInitGraph(msg: Extract<WorkerInboundMsg, { type: 'INIT_GRAPH' }>): void {
  stopLoop();
  const config: TopologySimConfig = { ...DEFAULT_TOPOLOGY_CONFIG, ...msg.config };
  const seed = msg.seed ?? 202650;

  const csrData = buildCsrAndMasses(
    msg.nodeCount,
    msg.edgeSources,
    msg.edgeTargets,
    msg.edgeWeights,
    msg.edgeKindFlags,
    msg.nodeFlags,
    msg.nodeInfoDensity,
  );

  const temperatures = new Float32Array(msg.nodeCount);
  temperatures.fill(msg.hasSnapshot ? 0.08 : 1.0);
  for (let i = 0; i < msg.nodeCount; i++) {
    if (((msg.nodeFlags[i] ?? 0) & NodeFlag.PINNED) !== 0) {
      temperatures[i] = 0.0;
    }
  }

  const active: ActiveWorkerSim = {
    nodeCount: msg.nodeCount,
    realCount: csrData.realCount,
    edgeCount: msg.edgeCount,
    countL1: 1,
    countL0: 1,

    positions: msg.positions,
    anchorPositions: new Float32Array(msg.positions),
    forces: new Float32Array(msg.nodeCount * 3),
    prevForces: new Float32Array(msg.nodeCount * 3),
    masses: csrData.masses,
    nodeRadii: csrData.radii,
    nodeBridgeScore: new Float32Array(msg.nodeCount),
    temperatures,
    nodeFlags: msg.nodeFlags,

    edgeSources: msg.edgeSources,
    edgeTargets: msg.edgeTargets,
    edgeWeights: msg.edgeWeights,
    edgeKindFlags: msg.edgeKindFlags,
    edgeControlPoints: new Float32Array(msg.edgeCount * 3),

    clusterL1: new Uint32Array(msg.nodeCount),
    clusterL0: new Uint32Array(msg.nodeCount),
    clusterColorsRgb: new Float32Array(16 * 3),
    centroidsL1: new Float32Array(16 * 3),
    centroidsL0: new Float32Array(3),
    vaultCenter: [0, 0, 0] as Vec3Tuple,

    fullCsr: csrData.full,
    csrData,
    octree: new FlatOctreePool(Math.max(4096, Math.ceil(msg.nodeCount * 2.8))),
    config,

    globalSpeed: 0.8,
    tick: 0,
    maxTicks: msg.hasSnapshot ? config.maxTicksIncremental : config.maxTicksGenesis,
    calmTicks: 0,
    isIncremental: msg.hasSnapshot,
    state: 'running',
    modularityQ: 0,
    seed,
    paused: false,
    sparePositionBuffer: null,
  };

  runCommunitiesForActive(active);
  sim = active;
  sendCommunitiesAndHeb(active);
}

function handleIncrementalUpdate(
  msg: Extract<WorkerInboundMsg, { type: 'UPDATE_INCREMENTAL' }>,
): void {
  if (!sim) return;
  stopLoop();

  const csrData = buildCsrAndMasses(
    msg.nodeCount,
    msg.edgeSources,
    msg.edgeTargets,
    msg.edgeWeights,
    msg.edgeKindFlags,
    msg.nodeFlags,
    msg.nodeInfoDensity,
  );

  // Mapa de temperatura incremental T_i (nuevas=1.0, 1-hop=0.45, 2-hop=0.15, resto=0.02, PINNED=0.0)
  const temperatures = new Float32Array(msg.nodeCount);
  temperatures.fill(0.02);

  for (let i = msg.newNodeStartIndex; i < msg.nodeCount; i++) {
    temperatures[i] = 1.0;
  }
  for (let k = 0; k < msg.modifiedNodeIndices.length; k++) {
    const idx = msg.modifiedNodeIndices[k]!;
    if (idx < msg.nodeCount) {
      temperatures[idx] = Math.max(temperatures[idx]!, idx >= msg.newNodeStartIndex ? 1.0 : 0.45);
    }
  }

  // Propagar 1 salto (0.45) y 2 saltos (0.15)
  const { offsets, neighbors } = csrData.full;
  for (let i = 0; i < msg.nodeCount; i++) {
    if (temperatures[i]! >= 0.99) {
      const s = offsets[i]!;
      const e = offsets[i + 1]!;
      for (let k = s; k < e; k++) {
        const nb1 = neighbors[k]!;
        if (temperatures[nb1]! < 0.45) temperatures[nb1] = 0.45;
      }
    }
  }
  for (let i = 0; i < msg.nodeCount; i++) {
    if (temperatures[i]! >= 0.44 && temperatures[i]! < 0.99) {
      const s = offsets[i]!;
      const e = offsets[i + 1]!;
      for (let k = s; k < e; k++) {
        const nb2 = neighbors[k]!;
        if (temperatures[nb2]! < 0.15) temperatures[nb2] = 0.15;
      }
    }
  }
  for (let i = 0; i < msg.nodeCount; i++) {
    if (((msg.nodeFlags[i] ?? 0) & NodeFlag.PINNED) !== 0) {
      temperatures[i] = 0.0;
    }
  }

  sim.nodeCount = msg.nodeCount;
  sim.realCount = csrData.realCount;
  sim.edgeCount = msg.edgeCount;
  sim.positions = msg.positions;
  sim.anchorPositions = new Float32Array(msg.positions);
  sim.forces = new Float32Array(msg.nodeCount * 3);
  sim.prevForces = new Float32Array(msg.nodeCount * 3);
  sim.masses = csrData.masses;
  sim.nodeRadii = csrData.radii;
  sim.nodeBridgeScore = new Float32Array(msg.nodeCount);
  sim.temperatures = temperatures;
  sim.nodeFlags = msg.nodeFlags;
  sim.edgeSources = msg.edgeSources;
  sim.edgeTargets = msg.edgeTargets;
  sim.edgeWeights = msg.edgeWeights;
  sim.edgeKindFlags = msg.edgeKindFlags;
  sim.edgeControlPoints = new Float32Array(msg.edgeCount * 3);
  sim.fullCsr = csrData.full;
  sim.csrData = csrData;
  sim.octree = new FlatOctreePool(Math.max(4096, Math.ceil(msg.nodeCount * 2.8)));
  sim.sparePositionBuffer = null;

  sim.tick = 0;
  sim.maxTicks = sim.config.maxTicksIncremental;
  sim.calmTicks = 0;
  sim.isIncremental = true;
  sim.globalSpeed = 0.6;
  sim.state = 'running';
  sim.paused = false;

  runCommunitiesForActive(sim);
  sendCommunitiesAndHeb(sim);
  runTick();
}

workerScope.onmessage = (event: MessageEvent<WorkerInboundMsg>): void => {
  const msg = event.data;

  switch (msg.type) {
    case 'INIT_GRAPH':
      handleInitGraph(msg);
      break;

    case 'STEP_START':
      if (!sim) return;
      sim.paused = false;
      if (sim.state === 'settled') {
        sim.state = 'running';
        sim.calmTicks = 0;
        sim.tick = 0;
      }
      runTick();
      break;

    case 'PAUSE':
      if (!sim) return;
      sim.paused = true;
      stopLoop();
      break;

    case 'REHEAT': {
      if (!sim) return;
      stopLoop();
      const targetEnergy = Math.max(0.1, Math.min(1.0, msg.energy));
      if (msg.targetNodes && msg.targetNodes.length > 0) {
        for (let k = 0; k < msg.targetNodes.length; k++) {
          const idx = msg.targetNodes[k]!;
          if (idx < sim.nodeCount && ((sim.nodeFlags[idx] ?? 0) & NodeFlag.PINNED) === 0) {
            sim.temperatures[idx] = Math.max(sim.temperatures[idx]!, targetEnergy);
          }
        }
      } else {
        for (let i = 0; i < sim.nodeCount; i++) {
          if (((sim.nodeFlags[i] ?? 0) & NodeFlag.PINNED) === 0) {
            sim.temperatures[i] = Math.max(sim.temperatures[i]!, targetEnergy);
          }
        }
      }
      sim.tick = 0;
      sim.maxTicks = Math.max(80, Math.round(targetEnergy * 180));
      sim.calmTicks = 0;
      sim.isIncremental = false;
      sim.state = 'running';
      sim.paused = false;
      runTick();
      break;
    }

    case 'CHAOS': {
      if (!sim) return;
      stopLoop();
      const rng = createDeterministicRng(msg.seed ?? ((Date.now() & 0xffffffff) ^ sim.nodeCount));
      for (let i = 0; i < sim.nodeCount; i++) {
        const fl = sim.nodeFlags[i]!;
        if ((fl & NodeFlag.PINNED) !== 0 || (fl & NodeFlag.FUTURE) !== 0) continue;
        const u = rng() * 2 - 1;
        const th = rng() * Math.PI * 2;
        const rp = Math.sqrt(Math.max(0, 1 - u * u));
        const r = 110 * Math.cbrt(rng());
        sim.positions[i * 3] = Math.cos(th) * rp * r;
        sim.positions[i * 3 + 1] = u * r;
        sim.positions[i * 3 + 2] = Math.sin(th) * rp * r;
        sim.temperatures[i] = 1.0;
      }
      sim.prevForces.fill(0);
      sim.tick = 0;
      sim.maxTicks = sim.config.maxTicksGenesis;
      sim.calmTicks = 0;
      sim.isIncremental = false;
      sim.globalSpeed = 0.8;
      sim.state = 'running';
      sim.paused = false;
      runTick();
      break;
    }

    case 'SET_PIN': {
      if (!sim) return;
      const i = msg.nodeIndex;
      if (i < 0 || i >= sim.nodeCount) return;
      if (msg.pinned) {
        sim.nodeFlags[i] = sim.nodeFlags[i]! | NodeFlag.PINNED;
        sim.temperatures[i] = 0.0;
        if (msg.x !== undefined && msg.y !== undefined && msg.z !== undefined) {
          sim.positions[i * 3] = msg.x;
          sim.positions[i * 3 + 1] = msg.y;
          sim.positions[i * 3 + 2] = msg.z;
          sim.anchorPositions[i * 3] = msg.x;
          sim.anchorPositions[i * 3 + 1] = msg.y;
          sim.anchorPositions[i * 3 + 2] = msg.z;
        }
      } else {
        sim.nodeFlags[i] = sim.nodeFlags[i]! & ~NodeFlag.PINNED;
        sim.temperatures[i] = 0.35;
      }
      break;
    }

    case 'UPDATE_CONFIG': {
      if (!sim) return;
      const prevGamma1 = sim.config.gamma1;
      const prevGamma0 = sim.config.gamma0;
      const prevKa = sim.config.ka;
      const prevKr = sim.config.kr;
      const prevKtax = sim.config.ktax;
      const prevTheta = sim.config.thetaCold;
      const prevLayout = sim.config.layoutMode ?? 'organic';
      sim.config = { ...sim.config, ...msg.config };
      const nextLayout = sim.config.layoutMode ?? 'organic';
      const layoutChanged = nextLayout !== prevLayout;
      const gammaChanged =
        Math.abs(sim.config.gamma1 - prevGamma1) > 0.001 ||
        Math.abs(sim.config.gamma0 - prevGamma0) > 0.001;
      const physicsChanged =
        layoutChanged ||
        Math.abs(sim.config.ka - prevKa) > 0.001 ||
        Math.abs(sim.config.kr - prevKr) > 0.001 ||
        Math.abs(sim.config.ktax - prevKtax) > 0.0005 ||
        Math.abs(sim.config.thetaCold - prevTheta) > 0.001;
      if (gammaChanged) {
        runCommunitiesForActive(sim);
        sendCommunitiesAndHeb(sim);
        emitAudit(sim);
      }
      if (physicsChanged && (sim.state === 'settled' || layoutChanged)) {
        const reheatT = layoutChanged ? 0.96 : 0.35;
        if (layoutChanged && nextLayout === 'galactic' && sim.galacticPlan) {
          // Proyección inicial coherente con el plan espectral de brazos (mismos ángulos y radios exactos)
          const plan = sim.galacticPlan;
          const rng = createDeterministicRng(sim.seed ^ 0x57e11a);
          const armStep = (Math.PI * 2) / Math.max(1, plan.numArms);
          for (let i = 0; i < sim.nodeCount; i++) {
            const fl = sim.nodeFlags[i] ?? 0;
            if ((fl & NodeFlag.PINNED) !== 0 || (fl & NodeFlag.FUTURE) !== 0) continue;
            const c = sim.clusterL1[i] ?? 0;
            const arm = c < plan.clusterArm.length ? plan.clusterArm[c]! : 0;
            let tx = 0;
            let ty = 0;
            let tz = 0;
            if (arm < 0) {
              const th = rng() * Math.PI * 2;
              const rad = 5 + rng() * 26;
              tx = Math.cos(th) * rad;
              ty = Math.sin(th) * rad;
              tz = (rng() - 0.5) * 24;
            } else {
              const s0 = sim.clusterL0[i] ?? 0;
              const l0Off = s0 < plan.l0RadialOffset.length ? plan.l0RadialOffset[s0]! : 0;
              const rBase = c < plan.clusterRadius.length ? plan.clusterRadius[c]! : 100;
              const rT = Math.max(36, rBase + l0Off + (rng() - 0.5) * 16);
              const thT =
                arm * armStep +
                plan.spiralTightness * Math.log(1 + rT / plan.spiralScaleR) +
                (rng() - 0.5) * 0.22;
              tx = Math.cos(thT) * rT;
              ty = Math.sin(thT) * rT;
              tz = (rng() - 0.5) * (16 * Math.exp(-rT / 85) + 7);
            }
            const i3 = i * 3;
            sim.positions[i3] = sim.positions[i3]! * 0.15 + tx * 0.85;
            sim.positions[i3 + 1] = sim.positions[i3 + 1]! * 0.15 + ty * 0.85;
            sim.positions[i3 + 2] = sim.positions[i3 + 2]! * 0.15 + tz * 0.85;
          }
        }
        for (let i = 0; i < sim.nodeCount; i++) {
          if (((sim.nodeFlags[i] ?? 0) & NodeFlag.PINNED) === 0) {
            sim.temperatures[i] = Math.max(sim.temperatures[i]!, reheatT);
          }
        }
        if (layoutChanged) {
          sim.prevForces.fill(0);
          sim.globalSpeed = 0.85;
        }
        sim.tick = 0;
        sim.maxTicks = layoutChanged ? 190 : 70;
        sim.calmTicks = 0;
        sim.isIncremental = false;
        sim.state = 'running';
        sim.paused = false;
        runTick();
      }
      break;
    }

    case 'UPDATE_INCREMENTAL':
      handleIncrementalUpdate(msg);
      break;

    case 'RETURN_BUFFER':
      if (sim && msg.positions.byteLength === sim.positions.byteLength) {
        sim.sparePositionBuffer = msg.positions;
      }
      break;

    case 'RUN_AUDIT':
      if (sim) emitAudit(sim);
      break;
  }
};
