import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  allocateSimulationBuffers,
  BarnesHutWorkerDriver,
  createValueCoalescer,
  DEFAULT_THEME_CONFIG,
  filterPatchNeedsFocusRecompute,
  type GraphDataset,
  type WorkerInboundMsg,
  type WorkerOutboundMsg,
} from '../../packages/core-graph/src/index.ts';

import {
  clearSandboxPrefs,
  getDefaultSandboxPrefs,
  loadSandboxPrefs,
  SANDBOX_PREFS_KEY,
  saveSandboxPrefs,
} from '../../apps/sandbox/src/prefs.ts';

function makeTinyDataset(): GraphDataset {
  const buffers = allocateSimulationBuffers(4, 3, 2);
  buffers.edgeSources.set([0, 1, 2]);
  buffers.edgeTargets.set([1, 2, 3]);
  buffers.edgeWeights.set([0.8, 0.7, 0.6]);
  return {
    schemaVersion: 2,
    datasetId: 'slider-test',
    nodes: [0, 1, 2, 3].map((i) => ({ index: i, id: `n${i}`, label: `N${i}`, clusterId: 0, degree: 1 })),
    edges: [0, 1, 2].map((i) => ({ index: i, sourceIndex: i, targetIndex: i + 1, weight: 0.7, kindFlags: 1 })),
    clusters: [],
    buffers,
    generatedAt: 0,
  };
}

class MockWorker {
  public onmessage: ((ev: MessageEvent<WorkerOutboundMsg>) => void) | null = null;
  public onerror: ((ev: ErrorEvent) => void) | null = null;
  public readonly posted: WorkerInboundMsg[] = [];

  public postMessage(msg: WorkerInboundMsg): void {
    this.posted.push(msg);
  }

  public emit(msg: WorkerOutboundMsg): void {
    this.onmessage?.({ data: msg } as MessageEvent<WorkerOutboundMsg>);
  }

  public terminate(): void {
    // noop
  }
}

describe('Sliders suaves · coalescing rAF y filtros puros de GPU', () => {
  it('createValueCoalescer agrupa ráfagas de input al último valor por frame', () => {
    const applied: number[] = [];
    const rafQueue: Array<() => void> = [];
    let nextId = 1;
    const coalescer = createValueCoalescer<number>((v) => applied.push(v), {
      now: () => 100,
      scheduleRaf: (cb) => {
        rafQueue.push(cb);
        return nextId++;
      },
      cancelRaf: () => {
        rafQueue.length = 0;
      },
    });

    for (let i = 1; i <= 50; i++) coalescer.schedule(i * 0.02);
    assert.equal(applied.length, 0);
    assert.equal(rafQueue.length, 1);

    rafQueue.shift()!();
    assert.deepEqual(applied, [1.0]);
    assert.equal(coalescer.hasPending(), false);
  });

  it('createValueCoalescer aplica flush inmediato en change/release', () => {
    const applied: number[] = [];
    let timerCb: (() => void) | null = null;
    const coalescer = createValueCoalescer<number>((v) => applied.push(v), {
      debounceMs: 180,
      setTimer: (cb) => {
        timerCb = cb;
        return 1 as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimer: () => {
        timerCb = null;
      },
    });

    coalescer.schedule(1.1);
    coalescer.schedule(1.4);
    assert.equal(applied.length, 0);
    assert.ok(timerCb !== null);

    coalescer.flush();
    assert.deepEqual(applied, [1.4]);
    assert.equal(timerCb, null);
  });

  it('filterPatchNeedsFocusRecompute omite recomputo de máscaras para filtros puros de GPU', () => {
    assert.equal(filterPatchNeedsFocusRecompute({ edgeBudget: 0.55 }), false);
    assert.equal(filterPatchNeedsFocusRecompute({ minEdgeWeight: 0.42 }), false);
    assert.equal(filterPatchNeedsFocusRecompute({ showLabels: false, showSynapticPulses: false }), false);
    assert.equal(filterPatchNeedsFocusRecompute({ focusMode: 'neighborhood' }), true);
    assert.equal(filterPatchNeedsFocusRecompute({ lensMode: 'bridges' }), true);
    assert.equal(filterPatchNeedsFocusRecompute({ roiMode: true }), true);
    assert.equal(filterPatchNeedsFocusRecompute({ enabledClasses: ['concept'] }), true);
  });

  it('BarnesHutWorkerDriver aplica backpressure latest-only en SET_LAYOUT_VISUALS (cero cola)', () => {
    const worker = new MockWorker();
    const ds = makeTinyDataset();
    const driver = new BarnesHutWorkerDriver({
      createWorker: () => worker as unknown as Worker,
    });
    driver.load(ds);

    // Simular fin de simulación (`settled`)
    worker.emit({
      type: 'FRAME_POSITIONS',
      positions: new Float32Array(ds.buffers.nodeCount * 3),
      clusterCentroids: new Float32Array(16 * 3),
      temperatures: new Float32Array(ds.buffers.nodeCount),
      energy: 0,
      maxDisp: 0,
      tick: 50,
      state: 'settled',
    });

    const beforeCount = worker.posted.filter((m) => m.type === 'SET_LAYOUT_VISUALS').length;
    assert.equal(beforeCount, 0);

    // Ráfaga de 30 pasos rápidos del slider Tractografía
    for (let i = 1; i <= 30; i++) {
      driver.setLayoutVisuals({ edgeBundling: Number((i / 30).toFixed(2)) });
    }

    const inFlightMsgs = worker.posted.filter((m) => m.type === 'SET_LAYOUT_VISUALS');
    assert.equal(inFlightMsgs.length, 1, 'solo debe haber 1 SET_LAYOUT_VISUALS en vuelo');
    assert.equal((inFlightMsgs[0] as Extract<WorkerInboundMsg, { type: 'SET_LAYOUT_VISUALS' }>).leafOrbit, undefined);

    // Al responder HEB_READY, se despacha exactamente 1 mensaje con el valor final más reciente (1.0)
    worker.emit({
      type: 'HEB_READY',
      edgeControlPoints: new Float32Array(ds.buffers.edgeCount * 3),
      edgeControlPoints2: new Float32Array(ds.buffers.edgeCount * 3),
    });

    const afterMsgs = worker.posted.filter((m) => m.type === 'SET_LAYOUT_VISUALS');
    assert.equal(afterMsgs.length, 2, 'solo 1 actualización adicional con el último valor');
    assert.equal((afterMsgs[1] as Extract<WorkerInboundMsg, { type: 'SET_LAYOUT_VISUALS' }>).edgeBundling, 1.0);
    driver.dispose();
  });

  it('conserva exactamente los valores predeterminados del preset bloqueado', () => {
    assert.equal(DEFAULT_THEME_CONFIG.edgeBundling, 0.90);
    assert.equal(DEFAULT_THEME_CONFIG.leafOrbit, 0.00);
    assert.equal(DEFAULT_THEME_CONFIG.edgeThinning, 1.00);
    assert.equal(DEFAULT_THEME_CONFIG.edgeCurvature, 1.40);
    assert.equal(DEFAULT_THEME_CONFIG.edgeWidth, 1.18);
    assert.equal(DEFAULT_THEME_CONFIG.restBrightness, 1.00);
    assert.equal(DEFAULT_THEME_CONFIG.colorSaturation, 1.80);
    assert.equal(DEFAULT_THEME_CONFIG.opacity, 1.00);
    assert.equal(DEFAULT_THEME_CONFIG.fogDensity, 0.49);
    assert.equal(DEFAULT_THEME_CONFIG.visualTheme, 'cosmic');
  });

  it('persiste, valida y restaura preferencias del sandbox en localStorage', () => {
    const store = new Map<string, string>();
    const mockStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    };

    const defaults = getDefaultSandboxPrefs();
    assert.equal(defaults.ka, 0.80);
    assert.equal(defaults.kr, 60.0);
    assert.equal(defaults.gamma1, 2.00);
    assert.equal(defaults.thetaCold, 1.35);
    assert.equal(defaults.ktax, 0.030);
    assert.equal(defaults.edgeBudget, 1.00);
    assert.equal(defaults.minEdgeWeight, 0.00);

    const custom = { ...defaults, colorPalette: 'holo-neuronal' as const, edgeCurvature: 0.95, kr: 42.5 };
    saveSandboxPrefs(custom, mockStorage);
    assert.ok(store.has(SANDBOX_PREFS_KEY));

    const loaded = loadSandboxPrefs(mockStorage);
    assert.equal(loaded.colorPalette, 'holo-neuronal');
    assert.equal(loaded.edgeCurvature, 0.95);
    assert.equal(loaded.kr, 42.5);

    // JSON corrupto cae con seguridad a los defaults
    store.set(SANDBOX_PREFS_KEY, '{corrupt');
    assert.deepEqual(loadSandboxPrefs(mockStorage), defaults);

    // clearSandboxPrefs restaura limpio
    saveSandboxPrefs(custom, mockStorage);
    clearSandboxPrefs(mockStorage);
    assert.equal(store.has(SANDBOX_PREFS_KEY), false);
    assert.deepEqual(loadSandboxPrefs(mockStorage), defaults);
  });
});
