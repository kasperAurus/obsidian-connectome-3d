import { rgbNormalizedToHex } from '../buffers';
import {
  DEFAULT_THEME_CONFIG,
  DEFAULT_TOPOLOGY_CONFIG,
  NodeFlag,
  type AuditReport,
  type FieldCluster,
  type GraphDataset,
  type ISimulationDriver,
  type SimulationState,
  type TopologySimConfig,
  type Vec3Tuple,
} from '../types';
import { runTopologicalAudit } from './audit';
import type { BarnesHutDriverCallbacks } from './driver';
import { computeHierarchicalEdgeBundling, updateClusterCentroids } from './heb';
import { applyLeafOrbits } from './leaf-orbits';
import {
  DEFAULT_SIM_SEED,
  fillDeterministicSpherePositions,
  runHierarchicalLeiden,
  runRecursiveLeidenSplit,
} from './leiden';
import { stepLinLogPhysics, type LinLogSimulationState } from './linlog';
import { FlatOctreePool } from './octree';
import { computeOklchPalette } from './oklch';
import {
  buildCsrAndMasses,
  computeBridgeScores,
  computeParticipationAndEntropy,
  labelLeidenClusters,
  type RealAndFullCsr,
} from './weights';

export interface FallbackDriverOptions {
  config?: Partial<TopologySimConfig>;
  callbacks?: BarnesHutDriverCallbacks;
  hasSnapshot?: boolean;
  seed?: number;
  leafOrbit?: number;
  edgeBundling?: number;
}

/**
 * Fallback automático de `ISimulationDriver` en hilo principal (1 tick por frame vía `setTimeout`)
 * usando exactamente el mismo motor v5 (Leiden + OKLCH + LinLog + Barnes-Hut 3D + HEB + Auditoría).
 * Se activa solo si el WebView/Electron bloquea la creación de `Blob` Workers.
 */
export class FallbackMainThreadDriver implements ISimulationDriver {
  private config: TopologySimConfig;
  private readonly callbacks: BarnesHutDriverCallbacks;
  private hasSnapshot: boolean;
  private readonly seed: number;

  private dataset: GraphDataset | null = null;
  private simState: LinLogSimulationState | null = null;
  private csrData: RealAndFullCsr | null = null;
  private modularityQ = 0;

  private timerId: ReturnType<typeof setTimeout> | null = null;
  private paused = false;
  private disposed = false;
  private _state: SimulationState = 'idle';
  private _energy = 0;
  private leafOrbit = DEFAULT_THEME_CONFIG.leafOrbit ?? 0.00;
  private edgeBundling = DEFAULT_THEME_CONFIG.edgeBundling ?? 0.90;
  private preOrbitPositions: Float32Array | null = null;
  private layoutVisualsTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingLeafOrbitDirty = false;
  private pendingBundlingDirty = false;

  constructor(options: FallbackDriverOptions = {}) {
    this.config = { ...DEFAULT_TOPOLOGY_CONFIG, ...options.config };
    this.callbacks = options.callbacks ?? {};
    this.hasSnapshot = options.hasSnapshot ?? false;
    this.seed = options.seed ?? DEFAULT_SIM_SEED;
    if (options.leafOrbit !== undefined) this.leafOrbit = options.leafOrbit;
    if (options.edgeBundling !== undefined) this.edgeBundling = options.edgeBundling;
  }

  public get state(): SimulationState {
    return this._state;
  }

  public get energy(): number {
    return this._energy;
  }

  public load(dataset: GraphDataset, hasSnapshot?: boolean): void {
    if (this.disposed) return;
    this.stopTimer();
    this.dataset = dataset;
    if (hasSnapshot !== undefined) this.hasSnapshot = hasSnapshot;

    const b = dataset.buffers;
    const csrData = buildCsrAndMasses(
      b.nodeCount,
      b.edgeSources,
      b.edgeTargets,
      b.edgeWeights,
      b.edgeKindFlags,
      b.nodeFlags,
      b.nodeInfoDensity,
    );
    this.csrData = csrData;

    b.nodeMasses.set(csrData.masses);
    b.nodeRadii.set(csrData.radii);

    const temperatures = new Float32Array(b.nodeCount);
    temperatures.fill(this.hasSnapshot ? 0.08 : 1.0);
    for (let i = 0; i < b.nodeCount; i++) {
      if (((b.nodeFlags[i] ?? 0) & NodeFlag.PINNED) !== 0) temperatures[i] = 0.0;
    }

    const leiden = runHierarchicalLeiden(
      csrData.realCount,
      csrData.realOffsets,
      csrData.realNeighbors,
      csrData.realWeights,
      this.config.gamma1,
      this.config.gamma0,
      this.seed + 1337,
      14,
    );
    const split = runRecursiveLeidenSplit(
      csrData.realCount,
      csrData.realOffsets,
      csrData.realNeighbors,
      csrData.realWeights,
      leiden.clusterL1,
      leiden.countL1,
      {
        seed: this.seed + 1337,
        maxClusters: 14,
        oversizedFraction: 0.28,
        gamma: Math.max(1.25, this.config.gamma0),
      },
    );
    this.modularityQ = leiden.modularityQ;

    b.nodeClusterIds.fill(15);
    b.nodeClusterL0.fill(0);
    for (let r = 0; r < csrData.realCount; r++) {
      const gi = csrData.realNodeIndices[r]!;
      b.nodeClusterIds[gi] = split.clusterL1[r]!;
      b.nodeClusterL0[gi] = leiden.clusterL0[r]!;
    }

    const palette = computeOklchPalette(
      split.countL1,
      csrData.realCount,
      split.clusterL1,
      csrData.realOffsets,
      csrData.realNeighbors,
      csrData.realWeights,
    );
    if (b.clusterCentroids.length < 16 * 3) b.clusterCentroids = new Float32Array(16 * 3);
    if (b.clusterColorsRgb.length < 16 * 3) b.clusterColorsRgb = new Float32Array(16 * 3);
    b.clusterColorsRgb.set(palette.subarray(0, b.clusterColorsRgb.length));
    b.clusterCount = split.countL1;

    const centroidsL0 = new Float32Array(Math.max(1, leiden.countL0) * 3);
    const { vaultCenter } = updateClusterCentroids(
      b.nodeCount,
      b.nodePositions,
      b.nodeFlags,
      b.nodeClusterIds,
      b.nodeClusterL0,
      split.countL1,
      leiden.countL0,
      b.clusterCentroids,
      centroidsL0,
    );

    computeBridgeScores(b.nodeCount, csrData.full, b.nodeClusterIds, b.nodeFlags, b.nodeBridgeScore);
    computeParticipationAndEntropy(
      b.nodeCount,
      csrData.full,
      b.nodeClusterIds,
      b.nodeFlags,
      b.nodeParticipationPi,
      b.nodeMixEntropy,
    );
    this.runHeb(b, centroidsL0, vaultCenter);

    const memberCounts = new Uint32Array(16);
    for (let i = 0; i < b.nodeCount; i++) {
      const cid = b.nodeClusterIds[i]!;
      if (cid < 16) memberCounts[cid] = memberCounts[cid]! + 1;
      const node = dataset.nodes[i];
      if (node) {
        node.clusterId = cid;
        node.bridgeScore = b.nodeBridgeScore[i];
        node.isBridge = (b.nodeBridgeScore[i] ?? 0) >= 0.35;
        if (node.isBridge) b.nodeFlags[i] = b.nodeFlags[i]! | NodeFlag.BRIDGE;
      }
    }

    const clusters: FieldCluster[] = [];
    for (let k = 0; k < split.countL1; k++) {
      const r = palette[k * 3] ?? 0.22;
      const g = palette[k * 3 + 1] ?? 0.74;
      const bl = palette[k * 3 + 2] ?? 0.97;
      clusters.push({
        index: k,
        id: `leiden:${k}`,
        label: '',
        sourceType: 'leiden',
        colorHex: rgbNormalizedToHex(r, g, bl),
        colorRgb: [r, g, bl],
        centroid: [
          b.clusterCentroids[k * 3] ?? 0,
          b.clusterCentroids[k * 3 + 1] ?? 0,
          b.clusterCentroids[k * 3 + 2] ?? 0,
        ],
        attractorStrength: this.config.ktax,
        radius: 28,
        memberCount: memberCounts[k] ?? 0,
        enabled: true,
        roiSelected: false,
      });
    }
        dataset.clusters = clusters;
    {
      const semanticLabels = labelLeidenClusters(dataset.nodes, b.nodeClusterIds,     dataset.clusters.length);
      for (let k = 0; k <     dataset.clusters.length; k++) {
        const cl =     dataset.clusters[k];
        if (cl && semanticLabels[k]) cl.label = semanticLabels[k]!;
      }
    }

    this.simState = {
      nodeCount: b.nodeCount,
      realCount: csrData.realCount,
      edgeCount: b.edgeCount,
      countL1: split.countL1,
      countL0: leiden.countL0,
      positions: b.nodePositions,
      anchorPositions: new Float32Array(b.nodePositions),
      forces: new Float32Array(b.nodeCount * 3),
      prevForces: new Float32Array(b.nodeCount * 3),
      masses: csrData.masses,
      temperatures,
      nodeFlags: b.nodeFlags,
      edgeSources: b.edgeSources,
      edgeTargets: b.edgeTargets,
      edgeWeights: b.edgeWeights,
      edgeKindFlags: b.edgeKindFlags,
      clusterL1: b.nodeClusterIds,
      clusterL0: b.nodeClusterL0,
      centroidsL1: b.clusterCentroids,
      centroidsL0,
      vaultCenter,
      fullCsr: csrData.full,
      octree: new FlatOctreePool(Math.max(4096, Math.ceil(b.nodeCount * 2.8))),
      config: this.config,
      globalSpeed: 0.8,
      tick: 0,
      maxTicks: this.hasSnapshot
        ? this.config.maxTicksIncremental
        : Math.min(220, this.config.maxTicksGenesis),
      calmTicks: 0,
      isIncremental: this.hasSnapshot,
      state: 'running',
    };

    this._state = 'running';
    this._energy = 1.0;
    this.preOrbitPositions = null;
    this.callbacks.onCommunitiesReady?.(dataset, this.modularityQ);
  }

  public start(): void {
    if (this.disposed || !this.simState) return;
    this.paused = false;
    if (this.simState.state === 'settled') {
      this.simState.state = 'running';
      this.simState.tick = 0;
      this.simState.calmTicks = 0;
      if (this.preOrbitPositions && this.dataset && this.preOrbitPositions.length === this.dataset.buffers.nodePositions.length) {
        this.dataset.buffers.nodePositions.set(this.preOrbitPositions);
      }
      this.preOrbitPositions = null;
    }
    this.scheduleStep();
  }

  public pause(): void {
    this.paused = true;
    this.stopTimer();
  }

  public reheat(energy = 0.55): void {
    if (this.disposed || !this.simState) return;
    const t = Math.max(0.1, Math.min(1.0, energy));
    for (let i = 0; i < this.simState.nodeCount; i++) {
      if (((this.simState.nodeFlags[i] ?? 0) & NodeFlag.PINNED) === 0) {
        this.simState.temperatures[i] = Math.max(this.simState.temperatures[i]!, t);
      }
    }
    this.simState.tick = 0;
    this.simState.maxTicks = 100;
    this.simState.calmTicks = 0;
    this.simState.isIncremental = false;
    this.simState.state = 'running';
    this.paused = false;
    if (this.preOrbitPositions && this.dataset && this.preOrbitPositions.length === this.dataset.buffers.nodePositions.length) {
      this.dataset.buffers.nodePositions.set(this.preOrbitPositions);
    }
    this.preOrbitPositions = null;
    this.scheduleStep();
  }

  public setPinned(nodeIndex: number, pinned: boolean, position?: Vec3Tuple): void {
    if (!this.simState) return;
    if (nodeIndex < 0 || nodeIndex >= this.simState.nodeCount) return;
    if (pinned) {
      this.simState.nodeFlags[nodeIndex] = this.simState.nodeFlags[nodeIndex]! | NodeFlag.PINNED;
      this.simState.temperatures[nodeIndex] = 0;
      if (position) {
        this.simState.positions[nodeIndex * 3] = position[0];
        this.simState.positions[nodeIndex * 3 + 1] = position[1];
        this.simState.positions[nodeIndex * 3 + 2] = position[2];
      }
    } else {
      this.simState.nodeFlags[nodeIndex] = this.simState.nodeFlags[nodeIndex]! & ~NodeFlag.PINNED;
      this.simState.temperatures[nodeIndex] = 0.35;
    }
  }

  public updateConfig(patch: Partial<TopologySimConfig>): void {
    const prevGamma1 = this.config.gamma1;
    const prevGamma0 = this.config.gamma0;
    const prevKa = this.config.ka;
    const prevKr = this.config.kr;
    const prevKtax = this.config.ktax;
    const prevSmallR = this.config.smallClusterRadialScale ?? 0.58;
    const prevSmallC = this.config.smallClusterCohesion ?? 1.55;
    const prevTheta = this.config.thetaCold;

    this.config = { ...this.config, ...patch };
    if (!this.simState || !this.dataset || !this.csrData) return;
    this.simState.config = this.config;

    const gammaChanged =
      Math.abs(this.config.gamma1 - prevGamma1) > 0.001 ||
      Math.abs(this.config.gamma0 - prevGamma0) > 0.001;
    const physicsChanged =
      Math.abs(this.config.ka - prevKa) > 0.001 ||
      Math.abs(this.config.kr - prevKr) > 0.001 ||
      Math.abs(this.config.ktax - prevKtax) > 0.0005 ||
      Math.abs((this.config.smallClusterRadialScale ?? 0.58) - prevSmallR) > 0.001 ||
      Math.abs((this.config.smallClusterCohesion ?? 1.55) - prevSmallC) > 0.001 ||
      Math.abs(this.config.thetaCold - prevTheta) > 0.001;

    if (gammaChanged) {
      this.recomputeCommunities();
      this.runAudit();
    }
    if (physicsChanged && this.simState.state === 'settled') {
      this.reheat(0.35);
    }
  }

  private recomputeCommunities(): void {
    if (!this.simState || !this.dataset || !this.csrData) return;
    const ds = this.dataset;
    const b = ds.buffers;
    const csrData = this.csrData;

    const leiden = runHierarchicalLeiden(
      csrData.realCount,
      csrData.realOffsets,
      csrData.realNeighbors,
      csrData.realWeights,
      this.config.gamma1,
      this.config.gamma0,
      this.seed + 1337,
      14,
    );
    const split = runRecursiveLeidenSplit(
      csrData.realCount,
      csrData.realOffsets,
      csrData.realNeighbors,
      csrData.realWeights,
      leiden.clusterL1,
      leiden.countL1,
      {
        seed: this.seed + 1337,
        maxClusters: 14,
        oversizedFraction: 0.28,
        gamma: Math.max(1.25, this.config.gamma0),
      },
    );
    this.modularityQ = leiden.modularityQ;

    b.nodeClusterIds.fill(15);
    b.nodeClusterL0.fill(0);
    for (let r = 0; r < csrData.realCount; r++) {
      const gi = csrData.realNodeIndices[r]!;
      b.nodeClusterIds[gi] = split.clusterL1[r]!;
      b.nodeClusterL0[gi] = leiden.clusterL0[r]!;
    }

    const palette = computeOklchPalette(
      split.countL1,
      csrData.realCount,
      split.clusterL1,
      csrData.realOffsets,
      csrData.realNeighbors,
      csrData.realWeights,
    );
    b.clusterColorsRgb.set(palette.subarray(0, b.clusterColorsRgb.length));
    b.clusterCount = split.countL1;

    const centroidsL0 = new Float32Array(Math.max(1, leiden.countL0) * 3);
    const { vaultCenter } = updateClusterCentroids(
      b.nodeCount,
      b.nodePositions,
      b.nodeFlags,
      b.nodeClusterIds,
      b.nodeClusterL0,
      split.countL1,
      leiden.countL0,
      b.clusterCentroids,
      centroidsL0,
    );

    computeBridgeScores(b.nodeCount, csrData.full, b.nodeClusterIds, b.nodeFlags, b.nodeBridgeScore);
    computeParticipationAndEntropy(
      b.nodeCount,
      csrData.full,
      b.nodeClusterIds,
      b.nodeFlags,
      b.nodeParticipationPi,
      b.nodeMixEntropy,
    );
    this.runHeb(b, centroidsL0, vaultCenter);

    const memberCounts = new Uint32Array(16);
    for (let i = 0; i < b.nodeCount; i++) {
      const cid = b.nodeClusterIds[i]!;
      if (cid < 16) memberCounts[cid] = memberCounts[cid]! + 1;
      const node = ds.nodes[i];
      if (node) {
        node.clusterId = cid;
        node.bridgeScore = b.nodeBridgeScore[i];
        node.isBridge = (b.nodeBridgeScore[i] ?? 0) >= 0.35;
        b.nodeFlags[i] = node.isBridge
          ? b.nodeFlags[i]! | NodeFlag.BRIDGE
          : b.nodeFlags[i]! & ~NodeFlag.BRIDGE;
      }
    }

    const clusters: FieldCluster[] = [];
    for (let k = 0; k < split.countL1; k++) {
      const r = palette[k * 3] ?? 0.22;
      const g = palette[k * 3 + 1] ?? 0.74;
      const bl = palette[k * 3 + 2] ?? 0.97;
      const prev = ds.clusters[k];
      clusters.push({
        index: k,
        id: `leiden:${k}`,
        label: '',
        sourceType: 'leiden',
        colorHex: rgbNormalizedToHex(r, g, bl),
        colorRgb: [r, g, bl],
        centroid: [
          b.clusterCentroids[k * 3] ?? 0,
          b.clusterCentroids[k * 3 + 1] ?? 0,
          b.clusterCentroids[k * 3 + 2] ?? 0,
        ],
        attractorStrength: this.config.ktax,
        radius: 28,
        memberCount: memberCounts[k] ?? 0,
        enabled: prev?.enabled ?? true,
        roiSelected: prev?.roiSelected ?? false,
      });
    }
        ds.clusters = clusters;
    {
      const semanticLabels = labelLeidenClusters(ds.nodes, b.nodeClusterIds,     ds.clusters.length);
      for (let k = 0; k <     ds.clusters.length; k++) {
        const cl =     ds.clusters[k];
        if (cl && semanticLabels[k]) cl.label = semanticLabels[k]!;
      }
    }

    this.simState.countL1 = split.countL1;
    this.simState.countL0 = leiden.countL0;
    this.simState.centroidsL0 = centroidsL0;
    this.simState.vaultCenter = vaultCenter;

    this.callbacks.onCommunitiesReady?.(ds, this.modularityQ);
  }

  public runAudit(): void {
    if (!this.simState || !this.csrData) return;
    const report: AuditReport = runTopologicalAudit({
      nodeCount: this.simState.nodeCount,
      realCount: this.simState.realCount,
      realNodeIndices: this.csrData.realNodeIndices,
      realIndexMap: this.csrData.realIndexMap,
      positions: this.simState.positions,
      masses: this.simState.masses,
      nodeFlags: this.simState.nodeFlags,
      realAdjOffsets: this.csrData.realOffsets,
      realAdjNeighbors: this.csrData.realNeighbors,
      realAdjWeights: this.csrData.realWeights,
      modularityQ: this.modularityQ,
      vaultCenter: this.simState.vaultCenter,
      octree: this.simState.octree,
    });
    this.callbacks.onAuditReport?.(report);
  }

  public resetToChaos(seed?: number): void {
    if (!this.simState) return;
    fillDeterministicSpherePositions(
      this.simState.positions,
      this.simState.nodeFlags,
      this.simState.nodeCount,
      seed ?? this.seed,
    );
    for (let i = 0; i < this.simState.nodeCount; i++) {
      const fl = this.simState.nodeFlags[i]!;
      this.simState.temperatures[i] = (fl & NodeFlag.PINNED) !== 0 ? 0.0 : 1.0;
    }
    this.simState.anchorPositions.set(this.simState.positions);
    this.simState.forces.fill(0);
    this.simState.prevForces.fill(0);
    const { vaultCenter } = updateClusterCentroids(
      this.simState.nodeCount,
      this.simState.positions,
      this.simState.nodeFlags,
      this.simState.clusterL1,
      this.simState.clusterL0,
      this.simState.countL1,
      this.simState.countL0,
      this.simState.centroidsL1,
      this.simState.centroidsL0,
    );
    this.simState.vaultCenter = vaultCenter;
    this.simState.globalSpeed = 0.8;
    this.simState.tick = 0;
    this.simState.maxTicks = Math.min(220, this.config.maxTicksGenesis);
    this.simState.calmTicks = 0;
    this.simState.isIncremental = false;
    this.simState.state = 'running';
    this.preOrbitPositions = null;
    this.scheduleStep();
  }

  /**
   * Evolución incremental (Régimen 3) con mapa de temperatura local T_i:
   * nuevos = 1.0, modificados / 1 salto = 0.45, 2 saltos = 0.15, resto = 0.02, PINNED = 0.0.
   */
  public updateIncremental(
    dataset: GraphDataset,
    modifiedNodeIndices: Uint32Array,
    newNodeStartIndex: number,
  ): void {
    if (this.disposed) return;
    this.stopTimer();
    this.dataset = dataset;

    const b = dataset.buffers;
    const csrData = buildCsrAndMasses(
      b.nodeCount,
      b.edgeSources,
      b.edgeTargets,
      b.edgeWeights,
      b.edgeKindFlags,
      b.nodeFlags,
      b.nodeInfoDensity,
    );
    this.csrData = csrData;
    b.nodeMasses.set(csrData.masses);
    b.nodeRadii.set(csrData.radii);

    const temperatures = new Float32Array(b.nodeCount);
    temperatures.fill(0.02);

    for (let i = newNodeStartIndex; i < b.nodeCount; i++) {
      temperatures[i] = 1.0;
    }
    for (let k = 0; k < modifiedNodeIndices.length; k++) {
      const idx = modifiedNodeIndices[k]!;
      if (idx < b.nodeCount) {
        temperatures[idx] = Math.max(temperatures[idx]!, idx >= newNodeStartIndex ? 1.0 : 0.45);
      }
    }

    const { offsets, neighbors } = csrData.full;
    for (let i = 0; i < b.nodeCount; i++) {
      if (temperatures[i]! >= 0.99) {
        const s = offsets[i]!;
        const e = offsets[i + 1]!;
        for (let k = s; k < e; k++) {
          const nb1 = neighbors[k]!;
          if (temperatures[nb1]! < 0.45) temperatures[nb1] = 0.45;
        }
      }
    }
    for (let i = 0; i < b.nodeCount; i++) {
      if (temperatures[i]! >= 0.44 && temperatures[i]! < 0.99) {
        const s = offsets[i]!;
        const e = offsets[i + 1]!;
        for (let k = s; k < e; k++) {
          const nb2 = neighbors[k]!;
          if (temperatures[nb2]! < 0.15) temperatures[nb2] = 0.15;
        }
      }
    }
    for (let i = 0; i < b.nodeCount; i++) {
      if (((b.nodeFlags[i] ?? 0) & NodeFlag.PINNED) !== 0) {
        temperatures[i] = 0.0;
      }
    }

    this.simState = {
      nodeCount: b.nodeCount,
      realCount: csrData.realCount,
      edgeCount: b.edgeCount,
      countL1: 1,
      countL0: 1,
      positions: b.nodePositions,
      anchorPositions: new Float32Array(b.nodePositions),
      forces: new Float32Array(b.nodeCount * 3),
      prevForces: new Float32Array(b.nodeCount * 3),
      masses: csrData.masses,
      temperatures,
      nodeFlags: b.nodeFlags,
      edgeSources: b.edgeSources,
      edgeTargets: b.edgeTargets,
      edgeWeights: b.edgeWeights,
      edgeKindFlags: b.edgeKindFlags,
      clusterL1: b.nodeClusterIds,
      clusterL0: b.nodeClusterL0,
      centroidsL1: b.clusterCentroids,
      centroidsL0: new Float32Array(3),
      vaultCenter: [0, 0, 0],
      fullCsr: csrData.full,
      octree: new FlatOctreePool(Math.max(4096, Math.ceil(b.nodeCount * 2.8))),
      config: this.config,
      globalSpeed: 0.6,
      tick: 0,
      maxTicks: this.config.maxTicksIncremental,
      calmTicks: 0,
      isIncremental: true,
      state: 'running',
    };

    this.recomputeCommunities();
    this._state = 'running';
    this._energy = 0.65;
    this.paused = false;
    this.preOrbitPositions = null;
    this.scheduleStep();
  }

  public setLayoutVisuals(patch: { leafOrbit?: number; edgeBundling?: number }): void {
    if (this.disposed) return;
    if (patch.leafOrbit !== undefined && Math.abs(patch.leafOrbit - this.leafOrbit) > 1e-6) {
      this.leafOrbit = patch.leafOrbit;
      this.pendingLeafOrbitDirty = true;
    }
    if (
      patch.edgeBundling !== undefined &&
      Math.abs(patch.edgeBundling - this.edgeBundling) > 1e-6
    ) {
      this.edgeBundling = patch.edgeBundling;
      this.pendingBundlingDirty = true;
    }
    if (!this.simState || !this.dataset || !this.csrData || this.simState.state !== 'settled') return;
    if (!this.pendingLeafOrbitDirty && !this.pendingBundlingDirty) return;
    if (this.layoutVisualsTimer !== null) return;
    this.layoutVisualsTimer = setTimeout(() => {
      this.layoutVisualsTimer = null;
      if (this.disposed || !this.simState || !this.dataset || !this.csrData) return;
      if (this.simState.state !== 'settled') return;
      const leafDirty = this.pendingLeafOrbitDirty;
      const bundlingDirty = this.pendingBundlingDirty;
      this.pendingLeafOrbitDirty = false;
      this.pendingBundlingDirty = false;
      const b = this.dataset.buffers;
      if (leafDirty) {
        this.applySettledOrbits(false);
        this.runHeb(b, this.simState.centroidsL0, this.simState.vaultCenter);
        this.callbacks.onPositionsUpdated?.(this.dataset, 'settled', 0, this.simState.tick);
        this.callbacks.onHebUpdated?.(this.dataset);
      } else if (bundlingDirty) {
        this.runHeb(b, this.simState.centroidsL0, this.simState.vaultCenter);
        this.callbacks.onHebUpdated?.(this.dataset);
      }
    }, 16);
  }

  public dispose(): void {
    this.disposed = true;
    this.stopTimer();
    if (this.layoutVisualsTimer !== null) {
      clearTimeout(this.layoutVisualsTimer);
      this.layoutVisualsTimer = null;
    }
    this.dataset = null;
    this.simState = null;
    this.csrData = null;
    this._state = 'idle';
  }

  private runHeb(
    b: GraphDataset['buffers'],
    centroidsL0: Float32Array,
    vaultCenter: Vec3Tuple,
  ): void {
    if (!b.edgeControlPoints2 || b.edgeControlPoints2.length !== b.edgeCount * 3) {
      b.edgeControlPoints2 = new Float32Array(b.edgeCount * 3);
    }
    computeHierarchicalEdgeBundling(
      b.edgeCount,
      b.edgeSources,
      b.edgeTargets,
      b.edgeWeights,
      b.edgeKindFlags,
      b.nodePositions,
      b.nodeClusterIds,
      b.nodeClusterL0,
      b.clusterCentroids,
      centroidsL0,
      vaultCenter,
      b.edgeControlPoints,
      { edgeBundling: this.edgeBundling, outControlPoints2: b.edgeControlPoints2 },
    );
  }

  private applySettledOrbits(capturePre: boolean): void {
    if (!this.simState || !this.dataset || !this.csrData) return;
    const b = this.dataset.buffers;
    if (capturePre || !this.preOrbitPositions || this.preOrbitPositions.length !== b.nodePositions.length) {
      this.preOrbitPositions = new Float32Array(b.nodePositions);
    } else {
      b.nodePositions.set(this.preOrbitPositions);
    }
    applyLeafOrbits({
      nodeCount: b.nodeCount,
      positions: b.nodePositions,
      nodeFlags: b.nodeFlags,
      clusterL1: b.nodeClusterIds,
      centroidsL1: b.clusterCentroids,
      csr: this.csrData.full,
      edgeKindFlags: b.edgeKindFlags,
      leafOrbit: this.leafOrbit,
      preOrbitPositions: this.preOrbitPositions,
    });
    const { vaultCenter } = updateClusterCentroids(
      b.nodeCount,
      b.nodePositions,
      b.nodeFlags,
      b.nodeClusterIds,
      b.nodeClusterL0,
      this.simState.countL1,
      this.simState.countL0,
      b.clusterCentroids,
      this.simState.centroidsL0,
    );
    this.simState.vaultCenter = vaultCenter;
  }

  private stopTimer(): void {
    if (this.timerId !== null) {
      clearTimeout(this.timerId);
      this.timerId = null;
    }
  }

  private scheduleStep(): void {
    this.stopTimer();
    if (this.disposed || this.paused || !this.simState || this.simState.state === 'settled') {
      return;
    }

    this.timerId = setTimeout(() => {
      this.timerId = null;
      if (this.disposed || this.paused || !this.simState || !this.dataset) return;

      const { energy, state } = stepLinLogPhysics(this.simState);
      this._state = state;
      this._energy = energy;

      const b = this.dataset.buffers;
      b.nodeTemperatures.set(this.simState.temperatures);
      for (let k = 0; k < this.dataset.clusters.length; k++) {
        const c = this.dataset.clusters[k];
        if (c) {
          c.centroid = [
            b.clusterCentroids[k * 3]!,
            b.clusterCentroids[k * 3 + 1]!,
            b.clusterCentroids[k * 3 + 2]!,
          ];
        }
      }

      if (state === 'settled') {
        this.applySettledOrbits(true);
      }

      if (state === 'settled' || this.simState.tick % 8 === 0) {
        this.runHeb(b, this.simState.centroidsL0, this.simState.vaultCenter);
        this.callbacks.onHebUpdated?.(this.dataset);
      }

      this.callbacks.onPositionsUpdated?.(this.dataset, state, energy, this.simState.tick);

      if (state === 'settled') {
        this.runAudit();
        this.stopTimer();
      } else {
        this.scheduleStep();
      }
    }, 16);
  }
}
