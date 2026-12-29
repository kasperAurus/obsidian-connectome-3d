import type { AuditReport, TopologySimConfig } from '../types';

/**
 * Protocolo Zero-Copy entre el hilo principal (`BarnesHutWorkerDriver`)
 * y el Web Worker matemático (`simulation.worker.ts`).
 */

export type WorkerInboundMsg =
  | {
      type: 'INIT_GRAPH';
      nodeCount: number;
      edgeCount: number;
      positions: Float32Array;
      edgeSources: Uint32Array;
      edgeTargets: Uint32Array;
      edgeWeights: Float32Array;
      edgeKindFlags: Uint8Array;
      nodeInfoDensity: Float32Array;
      nodeFlags: Uint8Array;
      hasSnapshot: boolean;
      seed?: number;
      config: TopologySimConfig;
      leafOrbit?: number;
      edgeBundling?: number;
    }
  | { type: 'STEP_START' }
  | { type: 'PAUSE' }
  | { type: 'REHEAT'; energy: number; targetNodes?: Uint32Array }
  | { type: 'CHAOS'; seed?: number }
  | {
      type: 'SET_PIN';
      nodeIndex: number;
      pinned: boolean;
      x?: number;
      y?: number;
      z?: number;
    }
  | { type: 'UPDATE_CONFIG'; config: Partial<TopologySimConfig> }
  | {
      type: 'UPDATE_INCREMENTAL';
      nodeCount: number;
      edgeCount: number;
      positions: Float32Array;
      edgeSources: Uint32Array;
      edgeTargets: Uint32Array;
      edgeWeights: Float32Array;
      edgeKindFlags: Uint8Array;
      nodeInfoDensity: Float32Array;
      nodeFlags: Uint8Array;
      modifiedNodeIndices: Uint32Array;
      newNodeStartIndex: number;
    }
  | { type: 'RETURN_BUFFER'; positions: Float32Array }
  | { type: 'RUN_AUDIT' }
  | { type: 'SET_LAYOUT_VISUALS'; leafOrbit?: number; edgeBundling?: number };

export type WorkerOutboundMsg =
  | {
      type: 'COMMUNITIES_READY';
      clusterIdsL1: Uint32Array;
      clusterIdsL0: Uint32Array;
      clusterColorsRgb: Float32Array;
      clusterCentroids: Float32Array;
      nodeMasses: Float32Array;
      nodeRadii: Float32Array;
      nodeBridgeScore: Float32Array;
      clusterCountL1: number;
      modularityQ: number;
    }
  | {
      type: 'FRAME_POSITIONS';
      positions: Float32Array;
      clusterCentroids: Float32Array;
      temperatures: Float32Array;
      energy: number;
      maxDisp: number;
      tick: number;
      state: 'running' | 'cooling' | 'settled';
    }
  | {
      type: 'HEB_READY';
      edgeControlPoints: Float32Array;
      edgeControlPoints2?: Float32Array;
    }
  | {
      type: 'AUDIT_REPORT';
      report: AuditReport;
    };

/** Fábrica inyectable para soportar Vite ES Workers y Blob inline en Obsidian iOS. */
export type WorkerFactory = () => Worker;
