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
import { DEFAULT_SIM_SEED } from './leiden';
import type { WorkerFactory, WorkerInboundMsg, WorkerOutboundMsg } from './protocol';
import { labelLeidenClusters } from './weights';

export interface BarnesHutDriverCallbacks {
  onCommunitiesReady?: (dataset: GraphDataset, modularityQ: number) => void;
  onPositionsUpdated?: (dataset: GraphDataset, state: SimulationState, energy: number, tick: number) => void;
  onHebUpdated?: (dataset: GraphDataset) => void;
  onAuditReport?: (report: AuditReport) => void;
  onError?: (error: Error) => void;
}

export interface BarnesHutDriverOptions {
  createWorker: WorkerFactory;
  config?: Partial<TopologySimConfig>;
  callbacks?: BarnesHutDriverCallbacks;
  hasSnapshot?: boolean;
  seed?: number;
  leafOrbit?: number;
  edgeBundling?: number;
}

/**
 * Implementación de `ISimulationDriver` que orquesta `simulation.worker.ts`
 * mediante transferencia Zero-Copy ping-pong de `Float32Array`.
 */
export class BarnesHutWorkerDriver implements ISimulationDriver {
  private worker: Worker | null = null;
  private readonly createWorker: WorkerFactory;
  private readonly callbacks: BarnesHutDriverCallbacks;
  private config: TopologySimConfig;
  private dataset: GraphDataset | null = null;
  private hasSnapshot: boolean;
  private seed: number;

  private _state: SimulationState = 'idle';
  private _energy = 0;
  private disposed = false;

  // Backpressure latest-only para sliders sin acumulación de cola en el Worker
  private leafOrbit = DEFAULT_THEME_CONFIG.leafOrbit ?? 0.00;
  private edgeBundling = DEFAULT_THEME_CONFIG.edgeBundling ?? 0.90;
  private layoutVisualsInFlight = false;
  private pendingLayoutVisuals: { leafOrbit?: number; edgeBundling?: number } | null = null;
  private communitiesInFlight = false;
  private pendingGammaPatch: Partial<TopologySimConfig> | null = null;
  private gammaDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingPhysicsPatch: Partial<TopologySimConfig> | null = null;
  private physicsThrottleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: BarnesHutDriverOptions) {
    this.createWorker = options.createWorker;
    this.callbacks = options.callbacks ?? {};
    this.config = { ...DEFAULT_TOPOLOGY_CONFIG, ...options.config };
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

  public getConfig(): TopologySimConfig {
    return { ...this.config };
  }

  public load(dataset: GraphDataset, hasSnapshot?: boolean): void {
    if (this.disposed) return;
    this.dataset = dataset;
    if (hasSnapshot !== undefined) this.hasSnapshot = hasSnapshot;
    this.ensureWorker();

    const b = dataset.buffers;
    const positions = new Float32Array(b.nodePositions);
    const edgeSources = new Uint32Array(b.edgeSources);
    const edgeTargets = new Uint32Array(b.edgeTargets);
    const edgeWeights = new Float32Array(b.edgeWeights);
    const edgeKindFlags = new Uint8Array(b.edgeKindFlags);
    const nodeInfoDensity = new Float32Array(b.nodeInfoDensity);
    const nodeFlags = new Uint8Array(b.nodeFlags);

    this._state = 'running';
    this._energy = 1.0;
    this.clearPendingControlQueues();
    this.communitiesInFlight = true;

    const msg: WorkerInboundMsg = {
      type: 'INIT_GRAPH',
      nodeCount: b.nodeCount,
      edgeCount: b.edgeCount,
      positions,
      edgeSources,
      edgeTargets,
      edgeWeights,
      edgeKindFlags,
      nodeInfoDensity,
      nodeFlags,
      hasSnapshot: this.hasSnapshot,
      seed: this.seed,
      config: this.config,
      leafOrbit: this.leafOrbit,
      edgeBundling: this.edgeBundling,
    };

    this.worker?.postMessage(msg, [
      positions.buffer,
      edgeSources.buffer,
      edgeTargets.buffer,
      edgeWeights.buffer,
      edgeKindFlags.buffer,
      nodeInfoDensity.buffer,
      nodeFlags.buffer,
    ]);
  }

  public start(): void {
    if (this.disposed || !this.worker) return;
    this._state = 'running';
    const msg: WorkerInboundMsg = { type: 'STEP_START' };
    this.worker.postMessage(msg);
  }

  public pause(): void {
    if (this.disposed || !this.worker) return;
    const msg: WorkerInboundMsg = { type: 'PAUSE' };
    this.worker.postMessage(msg);
  }

  public reheat(energy = 0.65, targetNodes?: Uint32Array): void {
    if (this.disposed || !this.worker) return;
    this._state = 'running';
    const msg: WorkerInboundMsg = { type: 'REHEAT', energy, targetNodes };
    if (targetNodes) {
      this.worker.postMessage(msg, [targetNodes.buffer]);
    } else {
      this.worker.postMessage(msg);
    }
  }

  public resetToChaos(seed?: number): void {
    if (this.disposed || !this.worker) return;
    this._state = 'running';
    this.layoutVisualsInFlight = false;
    this.pendingLayoutVisuals = null;
    const msg: WorkerInboundMsg = { type: 'CHAOS', seed: seed ?? this.seed };
    this.worker.postMessage(msg);
  }

  public setPinned(nodeIndex: number, pinned: boolean, position?: Vec3Tuple): void {
    if (this.disposed || !this.worker) return;
    if (this.dataset) {
      const flags = this.dataset.buffers.nodeFlags;
      if (nodeIndex >= 0 && nodeIndex < flags.length) {
        flags[nodeIndex] = pinned
          ? flags[nodeIndex]! | NodeFlag.PINNED
          : flags[nodeIndex]! & ~NodeFlag.PINNED;
      }
    }
    const msg: WorkerInboundMsg = {
      type: 'SET_PIN',
      nodeIndex,
      pinned,
      x: position?.[0],
      y: position?.[1],
      z: position?.[2],
    };
    this.worker.postMessage(msg);
  }

  public updateConfig(patch: Partial<TopologySimConfig>): void {
    if (this.disposed) return;
    this.config = { ...this.config, ...patch };
    if (!this.worker) return;

    const gammaPatch: Partial<TopologySimConfig> = {};
    const physicsPatch: Partial<TopologySimConfig> = {};
    let hasGamma = false;
    let hasPhysics = false;

    for (const key of Object.keys(patch) as Array<keyof TopologySimConfig>) {
      const val = patch[key];
      if (val === undefined) continue;
      if (key === 'gamma1' || key === 'gamma0') {
        (gammaPatch as Record<string, unknown>)[key] = val;
        hasGamma = true;
      } else {
        (physicsPatch as Record<string, unknown>)[key] = val;
        hasPhysics = true;
      }
    }

    if (hasGamma) {
      this.pendingGammaPatch = { ...(this.pendingGammaPatch ?? {}), ...gammaPatch };
      if (this.gammaDebounceTimer !== null) clearTimeout(this.gammaDebounceTimer);
      this.gammaDebounceTimer = setTimeout(() => {
        this.gammaDebounceTimer = null;
        this.flushGammaConfig();
      }, 180);
    }

    if (hasPhysics) {
      this.pendingPhysicsPatch = { ...(this.pendingPhysicsPatch ?? {}), ...physicsPatch };
      if (this.physicsThrottleTimer === null) {
        this.physicsThrottleTimer = setTimeout(() => {
          this.physicsThrottleTimer = null;
          this.flushPhysicsConfig();
        }, 48);
      }
    }
  }

  public setLayoutVisuals(patch: { leafOrbit?: number; edgeBundling?: number }): void {
    if (this.disposed) return;
    const effective: { leafOrbit?: number; edgeBundling?: number } = {};
    if (patch.leafOrbit !== undefined && Math.abs(patch.leafOrbit - this.leafOrbit) > 1e-6) {
      this.leafOrbit = patch.leafOrbit;
      effective.leafOrbit = patch.leafOrbit;
    }
    if (
      patch.edgeBundling !== undefined &&
      Math.abs(patch.edgeBundling - this.edgeBundling) > 1e-6
    ) {
      this.edgeBundling = patch.edgeBundling;
      effective.edgeBundling = patch.edgeBundling;
    }
    if (effective.leafOrbit === undefined && effective.edgeBundling === undefined) return;
    if (!this.worker) return;

    if (this._state !== 'settled') {
      // Mientras la simulación corre, solo actualiza escalares en Worker sin encolar trabajo pesado.
      const msg: WorkerInboundMsg = {
        type: 'SET_LAYOUT_VISUALS',
        leafOrbit: effective.leafOrbit,
        edgeBundling: effective.edgeBundling,
      };
      this.worker.postMessage(msg);
      return;
    }

    this.pendingLayoutVisuals = { ...(this.pendingLayoutVisuals ?? {}), ...effective };
    if (!this.layoutVisualsInFlight) {
      this.flushLayoutVisuals();
    }
  }

  private flushLayoutVisuals(): void {
    if (this.disposed || !this.worker || !this.pendingLayoutVisuals) return;
    const patch = this.pendingLayoutVisuals;
    this.pendingLayoutVisuals = null;
    this.layoutVisualsInFlight = this._state === 'settled';
    const msg: WorkerInboundMsg = {
      type: 'SET_LAYOUT_VISUALS',
      leafOrbit: patch.leafOrbit,
      edgeBundling: patch.edgeBundling,
    };
    this.worker.postMessage(msg);
  }

  private flushGammaConfig(): void {
    if (this.disposed || !this.worker || !this.pendingGammaPatch || this.communitiesInFlight) {
      return;
    }
    const patch = this.pendingGammaPatch;
    this.pendingGammaPatch = null;
    this.communitiesInFlight = true;
    const msg: WorkerInboundMsg = { type: 'UPDATE_CONFIG', config: patch };
    this.worker.postMessage(msg);
  }

  private flushPhysicsConfig(): void {
    if (this.disposed || !this.worker || !this.pendingPhysicsPatch) return;
    const patch = this.pendingPhysicsPatch;
    this.pendingPhysicsPatch = null;
    this.layoutVisualsInFlight = false;
    this.pendingLayoutVisuals = null;
    const msg: WorkerInboundMsg = { type: 'UPDATE_CONFIG', config: patch };
    this.worker.postMessage(msg);
  }

  private clearPendingControlQueues(): void {
    this.layoutVisualsInFlight = false;
    this.pendingLayoutVisuals = null;
    this.communitiesInFlight = false;
    this.pendingGammaPatch = null;
    this.pendingPhysicsPatch = null;
    if (this.gammaDebounceTimer !== null) {
      clearTimeout(this.gammaDebounceTimer);
      this.gammaDebounceTimer = null;
    }
    if (this.physicsThrottleTimer !== null) {
      clearTimeout(this.physicsThrottleTimer);
      this.physicsThrottleTimer = null;
    }
  }

  public updateIncremental(
    dataset: GraphDataset,
    modifiedNodeIndices: Uint32Array,
    newNodeStartIndex: number,
  ): void {
    if (this.disposed) return;
    this.dataset = dataset;
    this.ensureWorker();

    const b = dataset.buffers;
    const positions = new Float32Array(b.nodePositions);
    const edgeSources = new Uint32Array(b.edgeSources);
    const edgeTargets = new Uint32Array(b.edgeTargets);
    const edgeWeights = new Float32Array(b.edgeWeights);
    const edgeKindFlags = new Uint8Array(b.edgeKindFlags);
    const nodeInfoDensity = new Float32Array(b.nodeInfoDensity);
    const nodeFlags = new Uint8Array(b.nodeFlags);
    const modifiedCopy = new Uint32Array(modifiedNodeIndices);

    this._state = 'running';
    this.clearPendingControlQueues();
    this.communitiesInFlight = true;
    const msg: WorkerInboundMsg = {
      type: 'UPDATE_INCREMENTAL',
      nodeCount: b.nodeCount,
      edgeCount: b.edgeCount,
      positions,
      edgeSources,
      edgeTargets,
      edgeWeights,
      edgeKindFlags,
      nodeInfoDensity,
      nodeFlags,
      modifiedNodeIndices: modifiedCopy,
      newNodeStartIndex,
    };

    this.worker?.postMessage(msg, [
      positions.buffer,
      edgeSources.buffer,
      edgeTargets.buffer,
      edgeWeights.buffer,
      edgeKindFlags.buffer,
      nodeInfoDensity.buffer,
      nodeFlags.buffer,
      modifiedCopy.buffer,
    ]);
  }

  public runAudit(): void {
    if (this.disposed || !this.worker) return;
    const msg: WorkerInboundMsg = { type: 'RUN_AUDIT' };
    this.worker.postMessage(msg);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearPendingControlQueues();
    this.worker?.terminate();
    this.worker = null;
    this.dataset = null;
    this._state = 'idle';
  }

  private ensureWorker(): void {
    if (this.worker) return;
    const worker = this.createWorker();
    worker.onmessage = (ev: MessageEvent<WorkerOutboundMsg>) => {
      this.handleWorkerMessage(ev.data);
    };
    worker.onerror = (ev: ErrorEvent) => {
      this.callbacks.onError?.(new Error(ev.message || 'Error en Simulation Worker'));
    };
    this.worker = worker;
  }

  private handleWorkerMessage(msg: WorkerOutboundMsg): void {
    if (this.disposed || !this.dataset) return;
    const ds = this.dataset;
    const b = ds.buffers;

    switch (msg.type) {
      case 'COMMUNITIES_READY': {
        if (msg.clusterIdsL1.length === b.nodeCount) {
          b.nodeClusterIds.set(msg.clusterIdsL1);
          b.nodeClusterL0.set(msg.clusterIdsL0);
          b.nodeMasses.set(msg.nodeMasses);
          b.nodeRadii.set(msg.nodeRadii);
          b.nodeBridgeScore.set(msg.nodeBridgeScore);
        }

        // Asegurar capacidad de 16 clusters en buffers si el dataset inicial tenía menos
        if (b.clusterCentroids.length < 16 * 3) {
          b.clusterCentroids = new Float32Array(16 * 3);
        }
        if (b.clusterColorsRgb.length < 16 * 3) {
          b.clusterColorsRgb = new Float32Array(16 * 3);
        }
        b.clusterCentroids.set(msg.clusterCentroids.subarray(0, b.clusterCentroids.length));
        b.clusterColorsRgb.set(msg.clusterColorsRgb.subarray(0, b.clusterColorsRgb.length));
        b.clusterCount = msg.clusterCountL1;

        // Reconstruir metadatos FieldCluster emergentes de Leiden
        const memberCounts = new Uint32Array(16);
        for (let i = 0; i < b.nodeCount; i++) {
          const cid = b.nodeClusterIds[i]!;
          if (cid < 16) memberCounts[cid] = memberCounts[cid]! + 1;
          const node = ds.nodes[i];
          if (node) {
            node.clusterId = cid;
            node.bridgeScore = b.nodeBridgeScore[i];
            node.isBridge = (b.nodeBridgeScore[i] ?? 0) >= 0.35;
            if (node.isBridge) {
              b.nodeFlags[i] = b.nodeFlags[i]! | NodeFlag.BRIDGE;
            }
          }
        }

        const nextClusters: FieldCluster[] = [];
        for (let k = 0; k < msg.clusterCountL1; k++) {
          const r = msg.clusterColorsRgb[k * 3] ?? 0.22;
          const g = msg.clusterColorsRgb[k * 3 + 1] ?? 0.74;
          const bl = msg.clusterColorsRgb[k * 3 + 2] ?? 0.97;
          const prev = ds.clusters[k];
          nextClusters.push({
            index: k,
            id: `leiden:${k}`,
            label: '',
            sourceType: 'leiden',
            colorHex: rgbNormalizedToHex(r, g, bl),
            colorRgb: [r, g, bl],
            centroid: [
              msg.clusterCentroids[k * 3] ?? 0,
              msg.clusterCentroids[k * 3 + 1] ?? 0,
              msg.clusterCentroids[k * 3 + 2] ?? 0,
            ],
            attractorStrength: this.config.ktax,
            radius: 28,
            memberCount: memberCounts[k] ?? 0,
            enabled: prev?.enabled ?? true,
            roiSelected: prev?.roiSelected ?? false,
          });
        }
        ds.clusters = nextClusters;
        {
          const semanticLabels = labelLeidenClusters(ds.nodes, b.nodeClusterIds, ds.clusters.length);
          for (let k = 0; k < ds.clusters.length; k++) {
            const cl = ds.clusters[k];
            if (cl && semanticLabels[k]) cl.label = semanticLabels[k]!;
          }
        }
        this.communitiesInFlight = false;
        this.callbacks.onCommunitiesReady?.(ds, msg.modularityQ);
        if (this.pendingGammaPatch && this.gammaDebounceTimer === null) {
          this.flushGammaConfig();
        }
        break;
      }

      case 'FRAME_POSITIONS': {
        if (msg.positions.length === b.nodePositions.length) {
          // Intercambio ping-pong zero-copy: devuelve el buffer anterior al Worker
          const previousPositions = b.nodePositions;
          b.nodePositions = msg.positions;
          const returnMsg: WorkerInboundMsg = {
            type: 'RETURN_BUFFER',
            positions: previousPositions,
          };
          this.worker?.postMessage(returnMsg, [previousPositions.buffer]);
        }

        const centCopyLen = Math.min(b.clusterCentroids.length, msg.clusterCentroids.length);
        b.clusterCentroids.set(msg.clusterCentroids.subarray(0, centCopyLen));
        for (let k = 0; k < ds.clusters.length; k++) {
          const c = ds.clusters[k];
          if (c && k * 3 + 2 < msg.clusterCentroids.length) {
            c.centroid = [
              msg.clusterCentroids[k * 3]!,
              msg.clusterCentroids[k * 3 + 1]!,
              msg.clusterCentroids[k * 3 + 2]!,
            ];
          }
        }

        if (msg.temperatures.length === b.nodeTemperatures.length) {
          b.nodeTemperatures.set(msg.temperatures);
        }

        this._state = msg.state;
        this._energy = msg.energy;
        this.callbacks.onPositionsUpdated?.(ds, msg.state, msg.energy, msg.tick);
        break;
      }

      case 'HEB_READY': {
        if (msg.edgeControlPoints.length === b.edgeControlPoints.length) {
          b.edgeControlPoints = msg.edgeControlPoints;
          if (msg.edgeControlPoints2 && msg.edgeControlPoints2.length === b.edgeControlPoints.length) {
            b.edgeControlPoints2 = msg.edgeControlPoints2;
          }
          this.callbacks.onHebUpdated?.(ds);
        }
        this.layoutVisualsInFlight = false;
        if (this.pendingLayoutVisuals !== null && this._state === 'settled') {
          this.flushLayoutVisuals();
        }
        break;
      }

      case 'AUDIT_REPORT': {
        this.callbacks.onAuditReport?.(msg.report);
        break;
      }
    }
  }
}
