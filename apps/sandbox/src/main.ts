import './styles.css';
import {
  BarnesHutWorkerDriver,
  ConnectomeEngine,
  DEFAULT_SIM_SEED,
  NodeFlag,
  createValueCoalescer,
  getNodeConnections,
  renderMatCapPreview,
  searchNodes,
  type AuditReport,
  type FocusMode,
  type GraphDataset,
  type GraphNode,
  type LensMode,
  type RoiBridgeDiagnostic,
  type SimulationState,
  type SphereStyle,
  type ValueCoalescerOptions,
  type ColorPaletteMode,
  type VisualThemeId,
} from '@core-graph';
import {
  generateOrganicCorpus,
  injectIncrementalNotes,
} from './corpus';
import { fetchPrivateIndice, parseSandboxGraphJson } from './private-indice';
import {
  clearSandboxPrefs,
  getDefaultSandboxPrefs,
  loadSandboxPrefs,
  saveSandboxPrefs,
  type SandboxPrefs,
} from './prefs';

const SPHERE_STYLES: ReadonlyArray<{
  id: SphereStyle;
  short: string;
  name: string;
  iconBg: string;
}> = [
  { id: 0, short: 'Vidrio', name: 'Vidrio luminiscente', iconBg: 'radial-gradient(circle at 35% 35%, #e0f2fe 0%, #38bdf8 60%, #0c4a6e 100%)' },
  { id: 1, short: 'Luz', name: 'Punto de luz', iconBg: 'radial-gradient(circle, #ffffff 0%, #38bdf8 50%, rgba(56,189,248,0) 100%)' },
  { id: 2, short: 'Blanco', name: 'Punto blanco', iconBg: '#ffffff' },
  { id: 3, short: 'Anillo', name: 'Anillo de cristal', iconBg: 'transparent' },
  { id: 4, short: 'Mate', name: 'Esfera mate', iconBg: '#38bdf8' },
  { id: 5, short: 'Agujero', name: 'Agujero Negro', iconBg: 'radial-gradient(circle, #000000 52%, #D91E36 78%, transparent 100%)' },
];

const LENS_ORDER: readonly LensMode[] = ['topics', 'recency', 'bridges', 'density', 'classes'];
const LENS_LABELS: Record<LensMode, string> = {
  topics: 'Temas',
  recency: 'Recencia',
  bridges: 'Puentes',
  density: 'Densidad',
  classes: 'Clases',
};

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Elemento faltante en sandbox: #${id}`);
  return el as T;
}

class SandboxApp {
  private readonly engine: ConnectomeEngine;
  private readonly driver: BarnesHutWorkerDriver;
  private dataset: GraphDataset | null = null;
  private prefs: SandboxPrefs;

  private seed = DEFAULT_SIM_SEED;
  private currentScale = 5000;
  private selectedIndex: number | null = null;
  private pathStartIdx: number | null = null;
  private waitingPathB = false;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    const viewport = byId<HTMLDivElement>('viewport');
    this.prefs = loadSandboxPrefs();

    this.engine = new ConnectomeEngine({
      container: viewport,
      preferredBackend: 'webgl2',
      theme: {
        visualTheme: this.prefs.visualTheme,
        colorPalette: this.prefs.colorPalette,
        sphereStyle: this.prefs.sphereStyle,
        useAdditiveBlending: this.prefs.useAdditiveBlending,
        galaxiaEstelar: this.prefs.galaxiaEstelar,
        nodeSizeScale: this.prefs.nodeSizeScale,
        hubScale: this.prefs.hubScale,
        restBrightness: this.prefs.restBrightness,
        colorSaturation: this.prefs.colorSaturation,
        opacity: this.prefs.opacity,
        edgeCurvature: this.prefs.edgeCurvature,
        edgeBundling: this.prefs.edgeBundling,
        leafOrbit: this.prefs.leafOrbit,
        edgeThinning: this.prefs.edgeThinning,
        hubHierarchy: this.prefs.hubHierarchy,
        synapticPulse: this.prefs.synapticPulse,
        holoRings: this.prefs.holoRings,
        depthAttenuation: this.prefs.depthAttenuation,
        bloom: this.prefs.bloom,
        ambientVoid: this.prefs.ambientVoid,
        toneMapper: this.prefs.toneMapper,
        hdrExposure: 1.08,
        edgeWidth: this.prefs.edgeWidth,
        fogDensity: this.prefs.fogDensity,
        breathingAmplitude: this.prefs.breathing ? 0.24 : 0,
        lodDebug: this.prefs.lodDebug,
      },
      filters: {
        edgeBudget: this.prefs.edgeBudget,
        minEdgeWeight: this.prefs.minEdgeWeight,
        showLabels: this.prefs.showLabels,
        showSynapticPulses: this.prefs.showSynapticPulses,
      },
      callbacks: {
        onMetrics: (m) => {
          const fpsEl = byId<HTMLElement>('stat-fps');
          fpsEl.textContent = m.fps > 0 ? String(m.fps) : '--';
          fpsEl.classList.toggle('mid', m.fps >= 30 && m.fps < 50);
          fpsEl.classList.toggle('low', m.fps > 0 && m.fps < 30);
          byId<HTMLElement>('stat-nodes').textContent = `${m.totalNodes.toLocaleString()}n`;
          this.setPhysStatus(m.simulationState);
        },
        onSelectNode: (node) => this.handleNodeSelected(node),
        onOpenNote: (node) => this.showToast(`onOpenNote → ${node.label}`),
        onPinNodeChange: (node, pinned) => {
          this.showToast(pinned ? `Anclado: ${node.label}` : `Desanclado: ${node.label}`);
          if (this.selectedIndex === node.index) this.renderNodeCard(node.index);
        },
        onError: (err, ctx) => this.showToast(`Error (${ctx}): ${err.message}`),
      },
    });

    this.driver = new BarnesHutWorkerDriver({
      config: {
        ka: this.prefs.ka,
        kr: this.prefs.kr,
        gamma1: this.prefs.gamma1,
        thetaCold: this.prefs.thetaCold,
        ktax: this.prefs.ktax,
        smallClusterRadialScale: this.prefs.smallClusterRadialScale,
        smallClusterCohesion: this.prefs.smallClusterCohesion,
      },
      seed: this.seed,
      leafOrbit: this.prefs.leafOrbit,
      edgeBundling: this.prefs.edgeBundling,
      createWorker: () =>
        new Worker(
          new URL('../../../packages/core-graph/src/simulation/simulation.worker.ts', import.meta.url),
          { type: 'module' },
        ),
      callbacks: {
        onCommunitiesReady: (ds, q) => {
          this.dataset = ds;
          this.engine.refreshRendererDataset(ds);
          this.engine.recomputeFocusMasks();
          this.renderClusterChips();
          this.updateLegendBar();
          this.setAuditSingle('q', q.toFixed(2), q >= 0.4 ? 'good' : q >= 0.25 ? 'mid' : 'low');
          this.driver.start();
        },
        onPositionsUpdated: (_ds, state) => {
          this.engine.syncPositionsToRenderer(state);
          this.setPhysStatus(state);
        },
        onHebUpdated: () => {
          this.engine.syncControlPointsToRenderer();
        },
        onAuditReport: (report) => this.renderAudit(report),
        onError: (err) => this.showToast(`Worker: ${err.message}`),
      },
    });

    this.engine.attachSimulationDriver(this.driver);
    void this.boot();
  }

  private async boot(): Promise<void> {
    const renderer = await this.engine.initializeWebGL2(true);
    const atlas = renderer.getMatCapAtlasCanvas();
    if (atlas) {
      renderMatCapPreview(atlas, byId<HTMLCanvasElement>('matcap-preview'));
    }

    this.bindUI();
    this.syncControlsFromPrefs();
    this.bindDragAndDrop();
    // Índice privado local (gitignored): si existe `/private-indice.json`, o si se pide
    // `?source=private`, se simula con esos datos; si no, corpus sintético público.
    const privateDs = await fetchPrivateIndice();
    if (privateDs) {
      this.applyLoadedDataset(privateDs);
      this.showToast(`Índice local privado: ${privateDs.nodes.length} nodos · ${privateDs.edges.length} aristas`);
    } else {
      this.loadSyntheticCorpus(this.currentScale);
      if (new URLSearchParams(window.location.search).get('source') === 'private') {
        this.showToast('No se encontró /private-indice.json; mostrando corpus sintético');
      }
    }
    this.engine.startLoop();
  }

  private applyLoadedDataset(ds: GraphDataset): void {
    this.clearPathState();
    this.selectedIndex = null;
    this.hideNodeCard();
    this.dataset = ds;
    this.engine.setDataset(ds);
    this.renderClusterChips();
    this.renderBreadcrumbs();
    this.updateLegendBar();
  }

  private loadSyntheticCorpus(scale: number): void {
    this.currentScale = scale;
    this.clearPathState();
    this.selectedIndex = null;
    this.hideNodeCard();
    const ds = generateOrganicCorpus(scale, this.seed);
    this.dataset = ds;
    this.setPhysStatus('running');
    this.engine.setDataset(ds);
    this.renderClusterChips();
    this.renderBreadcrumbs();
    this.updateLegendBar();
  }

  private handleNodeSelected(node: GraphNode | null): void {
    if (!node) {
      this.selectedIndex = null;
      this.hideNodeCard();
      this.renderBreadcrumbs();
      this.updateLegendBar();
      return;
    }

    if (this.waitingPathB && this.pathStartIdx !== null && node.index !== this.pathStartIdx) {
      this.waitingPathB = false;
      const res = this.engine.findPath(this.pathStartIdx, node.index);
      if (res && res.found) {
        this.showToast(`Ruta A→B hallada: ${res.hops} saltos`);
      } else {
        this.showToast('Sin ruta conectada entre ambas neuronas');
      }
      this.renderPathBar();
    }

    this.selectedIndex = node.index;
    this.renderNodeCard(node.index);
    this.renderBreadcrumbs();
    this.updateLegendBar();
  }

  private renderNodeCard(idx: number): void {
    if (!this.dataset) return;
    const ds = this.dataset;
    const node = ds.nodes[idx];
    if (!node) return;
    const cid = ds.buffers.nodeClusterIds[idx]!;
    const cl = ds.clusters[cid];

    byId<HTMLElement>('nc-dot').style.background = cl?.colorHex ?? '#38bdf8';
    byId<HTMLElement>('nc-title').textContent = node.label;
    byId<HTMLElement>('nc-cluster').textContent =
      cid === 15 ? 'Enjambre [[?]]' : (cl?.label ?? `Campo L${cid + 1}`);

    const fl = ds.buffers.nodeFlags[idx] ?? 0;
    byId<HTMLElement>('nc-type').textContent =
      (fl & NodeFlag.HUB) !== 0
        ? 'Hub / MOC'
        : (fl & NodeFlag.FUTURE) !== 0
          ? 'Concepto [[?]]'
          : (fl & NodeFlag.BRIDGE) !== 0
            ? 'Bisagra / Puente'
            : 'Nota';

    const typeEl = byId<HTMLElement>('nc-type');
    if (node.registryId && !typeEl.textContent?.includes(node.registryId)) {
      typeEl.textContent = `${typeEl.textContent ?? ''} · id:${node.registryId}`;
    }

    byId<HTMLElement>('nc-mass').textContent = (ds.buffers.nodeMasses[idx] ?? 1).toFixed(2);
    byId<HTMLElement>('nc-deg').textContent = String(node.degree);
    byId<HTMLElement>('nc-bridge').textContent = `${Math.round((ds.buffers.nodeBridgeScore[idx] ?? 0) * 100)}%`;
    byId<HTMLElement>('nc-temp').textContent = (ds.buffers.nodeTemperatures[idx] ?? 0).toFixed(2);
    byId<HTMLElement>('nc-btn-pin').textContent = (fl & NodeFlag.PINNED) !== 0 ? 'Desanclar' : 'Anclar';

    const pathBtn = byId<HTMLButtonElement>('nc-btn-path');
    pathBtn.classList.toggle('path-wait', this.waitingPathB && this.pathStartIdx === idx);
    pathBtn.textContent = this.waitingPathB && this.pathStartIdx === idx ? 'Elige B…' : 'Ruta A→B';

    const connBox = byId<HTMLElement>('conn-list');
    connBox.innerHTML = '';
    const conns = getNodeConnections(ds, idx, 16);
    for (let i = 0; i < conns.length; i++) {
      const c = conns[i]!;
      const nb = ds.nodes[c.neighborIndex];
      if (!nb) continue;
      const row = document.createElement('div');
      row.className = 'conn-item';
      const sym = c.direction === 2 ? '←' : c.direction === 1 ? '→' : '⇄';
      const cls = c.direction === 2 ? 'dir-in' : c.direction === 1 ? 'dir-out' : 'dir-bi';
      row.innerHTML = `<span class="${cls}" style="font-weight:700">${sym}</span><span class="conn-name"></span><span class="conn-w">${c.weight.toFixed(2)}</span>`;
      const nameSpan = row.querySelector('.conn-name');
      if (nameSpan) nameSpan.textContent = nb.label;
      row.addEventListener('click', () => {
        this.engine.selectNode(c.neighborIndex, true);
        this.engine.flyToNode(c.neighborIndex, 16);
      });
      connBox.appendChild(row);
    }

    byId<HTMLElement>('node-card').classList.add('open');
  }

  private hideNodeCard(): void {
    byId<HTMLElement>('node-card').classList.remove('open');
  }

  private renderBreadcrumbs(): void {
    const bar = byId<HTMLElement>('trail-bar');
    const items = this.engine.getBreadcrumbs();
    if (!this.dataset || items.length === 0) {
      bar.classList.remove('visible');
      return;
    }
    bar.classList.add('visible');
    bar.innerHTML = '<span class="crumb-sep crumb-prefix">Ruta:</span>';
    // Truncado central inteligente: conserva el inicio y el nodo activo legibles.
    const MAX_CRUMBS = 4;
    const shown: Array<number | null> =
      items.length > MAX_CRUMBS ? [items[0]!, null, ...items.slice(items.length - (MAX_CRUMBS - 1))] : [...items];
    shown.forEach((idx, i) => {
      if (i > 0) {
        const sep = document.createElement('span');
        sep.className = 'crumb-sep';
        sep.textContent = '›';
        bar.appendChild(sep);
      }
      if (idx === null) {
        const gap = document.createElement('span');
        gap.className = 'crumb-sep crumb-ellipsis';
        gap.textContent = '…';
        gap.title = `${items.length - MAX_CRUMBS} pasos intermedios`;
        bar.appendChild(gap);
        return;
      }
      const btn = document.createElement('button');
      const isCurrent = idx === this.selectedIndex;
      btn.className = 'crumb-btn' + (isCurrent ? ' current' : '') + (i === 0 ? ' crumb-first' : '');
      btn.textContent = this.dataset?.nodes[idx]?.label ?? `#${idx}`;
      btn.title = btn.textContent;
      btn.addEventListener('click', () => {
        this.engine.selectNode(idx, false);
        this.engine.flyToNode(idx, 16);
      });
      bar.appendChild(btn);
    });
  }

  private renderPathBar(): void {
    const bar = byId<HTMLElement>('path-bar');
    const nodes = this.engine.getFilterState().pathNodeIndices ?? [];
    if (!this.dataset || nodes.length < 2) {
      bar.classList.remove('visible');
      return;
    }
    bar.classList.add('visible');
    bar.innerHTML = '<span class="crumb-prefix" style="color:#38bdf8;font-weight:700">A→B:</span>';
    nodes.forEach((idx, i) => {
      if (i > 0) {
        const sep = document.createElement('span');
        sep.className = 'crumb-sep';
        sep.textContent = '→';
        bar.appendChild(sep);
      }
      const btn = document.createElement('button');
      btn.className = 'crumb-btn';
      btn.textContent = this.dataset?.nodes[idx]?.label ?? `#${idx}`;
      btn.addEventListener('click', () => this.engine.flyToNode(idx, 16));
      bar.appendChild(btn);
    });
    const clr = document.createElement('button');
    clr.className = 'close-x';
    clr.textContent = '×';
    clr.title = 'Limpiar ruta';
    clr.addEventListener('click', () => this.clearPathState());
    bar.appendChild(clr);
  }

  private clearPathState(): void {
    this.pathStartIdx = null;
    this.waitingPathB = false;
    this.engine.clearPath();
    this.renderPathBar();
    this.updateLegendBar();
  }

  private renderClusterChips(): void {
    if (!this.dataset) return;
    const box = byId<HTMLElement>('cluster-chips');
    box.innerHTML = '';
    const isRoi = Boolean(this.engine.getFilterState().roiMode);

    for (let k = 0; k < this.dataset.clusters.length; k++) {
      const c = this.dataset.clusters[k]!;
      const btn = document.createElement('button');
      btn.className =
        'chip' +
        (c.enabled === false ? ' off' : '') +
        (isRoi && c.roiSelected ? ' roi-on' : '');
      btn.innerHTML = `<span class="dot" style="background:${c.colorHex}"></span><span>${c.label}</span><span class="cnt">${c.memberCount}</span>`;
      btn.addEventListener('click', () => {
        if (this.engine.getFilterState().roiMode) {
          c.roiSelected = !c.roiSelected;
          const diag = this.engine.recomputeFocusMasks();
          this.renderRoiDiagnostic(diag);
        } else {
          c.enabled = c.enabled === false;
        }
        this.renderClusterChips();
      });
      box.appendChild(btn);
    }
  }

  private renderRoiDiagnostic(diag: RoiBridgeDiagnostic | null): void {
    const el = byId<HTMLElement>('roi-diag');
    if (!diag) {
      el.className = 'diag-box';
      return;
    }
    if (diag.selectedClusterCount < 2) {
      el.className = 'diag-box visible';
      el.textContent = 'Selecciona al menos 2 campos abajo para aislar sus puentes inter-zona.';
      return;
    }
    el.className = 'diag-box visible' + (diag.isStructuralGap ? '' : ' ok');
    el.textContent = diag.isStructuralGap
      ? `Brecha estructural: solo ${diag.bridgeEdgeCount} puentes (${diag.bridgeNodeCount} bisagras) conectan estos campos.`
      : `Acoplamiento activo: ${diag.bridgeEdgeCount} tractos inter-zona uniendo ${diag.bridgeNodeCount} nodos bisagra.`;
  }

  private setPhysStatus(st: SimulationState): void {
    const dot = byId<HTMLElement>('phys-dot');
    const lbl = byId<HTMLElement>('phys-label');
    if (st === 'settled' || st === 'idle') {
      dot.classList.remove('running');
      lbl.textContent = 'Reposo 0% CPU';
    } else if (st === 'cooling') {
      dot.classList.add('running');
      lbl.textContent = 'Enfriando';
    } else {
      dot.classList.add('running');
      lbl.textContent = 'Simulando';
    }
  }

  private setAuditSingle(key: string, valStr: string, cls: string): void {
    byId<HTMLElement>(`am-val-${key}`).textContent = valStr;
    byId<HTMLElement>(`am-dot-${key}`).className = `am-dot ${cls}`;
    byId<HTMLElement>(`ab-val-${key}`).textContent = valStr;
    byId<HTMLElement>(`ab-dot-${key}`).className = `am-dot ${cls}`;
  }

  private renderAudit(a: AuditReport): void {
    const grade = (v: number, good: number, mid: number): string =>
      v >= good ? 'good' : v >= mid ? 'mid' : 'low';
    this.setAuditSingle('q', a.modularityQ.toFixed(2), grade(a.modularityQ, 0.4, 0.25));
    this.setAuditSingle('rho', a.spearmanRho.toFixed(2), grade(a.spearmanRho, 0.55, 0.35));
    this.setAuditSingle('r10', `${Math.round(a.recallAt10 * 100)}%`, grade(a.recallAt10, 0.5, 0.3));
    this.setAuditSingle('hsep', a.hubSeparation.toFixed(2), grade(a.hubSeparation, 0.18, 0.1));
    byId<HTMLElement>('audit-ms').textContent = `${a.computeMs} ms`;
  }

  private updateLegendBar(): void {
    const bar = byId<HTMLElement>('legend-bar');
    const filters = this.engine.getFilterState();
    const pathLen = filters.pathNodeIndices?.length ?? 0;

    if (pathLen >= 2) {
      bar.innerHTML = `<span>Pathfinder A→B</span><span class="grad-chip" style="background:linear-gradient(90deg,#22d3ee,#facc15)"></span><span>${pathLen - 1} saltos</span>`;
      return;
    }
    if (filters.focusNodeIndex !== null && filters.focusMode === 'neighborhood') {
      bar.innerHTML = `<b class="dir-in">← Entrantes</b> · <b class="dir-out">→ Salientes</b> · <b class="dir-bi">⇄ Mutuos</b>`;
      return;
    }

    const lens = filters.lensMode ?? 'topics';
    if (lens === 'topics') {
      bar.innerHTML = `<span>Lente: Temas</span><span class="grad-chip" style="background:linear-gradient(90deg,#38bdf8,#a855f7,#f43f5e,#34d399,#facc15)"></span><span>OKLCH</span>`;
    } else if (lens === 'recency') {
      bar.innerHTML = `<span>Antigua</span><span class="grad-chip" style="background:linear-gradient(90deg,#3d38b8,#2eb8db,#ffa329,#fff5d6)"></span><span>Reciente</span>`;
    } else if (lens === 'bridges') {
      bar.innerHTML = `<span>Intrazona</span><span class="grad-chip" style="background:linear-gradient(90deg,#293347,#facc15)"></span><span>Bisagra</span>`;
    } else if (lens === 'classes') {
      bar.innerHTML = `<span>Clases / Origen</span><span class="grad-chip" style="background:linear-gradient(90deg,#facc15,#38bdf8,#a855f7,#f97316,#2dd4bf,#f43f5e,#94a3b8)"></span><span>7 clases</span>`;
    } else {
      bar.innerHTML = `<span>Semilla</span><span class="grad-chip" style="background:linear-gradient(90deg,#3d8fbd,#33d69e,#fac73d)"></span><span>MOC / Densa</span>`;
    }
  }

  private setLens(mode: LensMode, announce = false): void {
    this.engine.updateFilters({ lensMode: mode });
    byId<HTMLElement>('quick-lens-label').textContent = LENS_LABELS[mode];
    document.querySelectorAll<HTMLButtonElement>('[data-lens]').forEach((b) => {
      b.classList.toggle('active', b.dataset.lens === mode);
    });
    this.updateLegendBar();
    if (announce) this.showToast(`Lente: ${LENS_LABELS[mode]}`);
  }

  private setSphereStyle(id: SphereStyle, announce = false): void {
    const nextTheme =
      id === 5
        ? 'blackhole'
        : this.engine.getThemeConfig().visualTheme === 'blackhole'
          ? 'cosmic'
          : (this.engine.getThemeConfig().visualTheme ?? 'cosmic');
    this.engine.updateTheme({
      sphereStyle: id,
      visualTheme: nextTheme,
    });
    this.persistPrefsPatch({ sphereStyle: id, visualTheme: nextTheme });
    const info = SPHERE_STYLES.find((s) => s.id === id) ?? SPHERE_STYLES[1]!;
    byId<HTMLElement>('quick-sphere-label').textContent = info.short;
    const dot = byId<HTMLElement>('quick-sphere-dot');
    dot.style.background = info.iconBg;
    dot.style.border = info.id === 3 ? '1.5px solid #38bdf8' : 'none';
    document.querySelectorAll<HTMLButtonElement>('[data-sphere]').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.sphere) === id);
    });
    if (announce) this.showToast(`Esfera: ${info.name}`);
  }

  private persistPrefsPatch(patch: Partial<SandboxPrefs>): void {
    this.prefs = { ...this.prefs, ...patch };
    saveSandboxPrefs(this.prefs);
  }

  private syncControlsFromPrefs(): void {
    const p = this.prefs;
    const setSlider = (id: string, valId: string, value: number, text: string): void => {
      byId<HTMLInputElement>(id).value = String(value);
      byId<HTMLElement>(valId).textContent = text;
    };

    setSlider('ctrl-ka', 'val-ka', p.ka, p.ka.toFixed(2));
    setSlider('ctrl-kr', 'val-kr', p.kr, p.kr.toFixed(1));
    setSlider('ctrl-gamma1', 'val-gamma1', p.gamma1, p.gamma1.toFixed(2));
    setSlider('ctrl-theta', 'val-theta', p.thetaCold, p.thetaCold.toFixed(2));
    setSlider('ctrl-ktax', 'val-ktax', p.ktax, p.ktax.toFixed(3));
    setSlider('ctrl-small-radial', 'val-small-radial', p.smallClusterRadialScale, p.smallClusterRadialScale.toFixed(2));
    setSlider('ctrl-small-cohesion', 'val-small-cohesion', p.smallClusterCohesion, p.smallClusterCohesion.toFixed(2));

    setSlider('ctrl-node-scale', 'val-node-scale', p.nodeSizeScale, `${p.nodeSizeScale.toFixed(2)}×`);
    setSlider('ctrl-hub-scale', 'val-hub-scale', p.hubScale, `${p.hubScale.toFixed(2)}×`);
    setSlider('ctrl-brightness', 'val-brightness', p.restBrightness, p.restBrightness.toFixed(2));
    setSlider('ctrl-saturation', 'val-saturation', p.colorSaturation, `${p.colorSaturation.toFixed(2)}×`);
    setSlider('ctrl-opacity', 'val-opacity', p.opacity, p.opacity.toFixed(2));
    setSlider('ctrl-curv', 'val-curv', p.edgeCurvature, p.edgeCurvature.toFixed(2));
    setSlider('ctrl-bundling', 'val-bundling', p.edgeBundling, p.edgeBundling.toFixed(2));
    setSlider('ctrl-leaf-orbit', 'val-leaf-orbit', p.leafOrbit, p.leafOrbit.toFixed(2));
    setSlider('ctrl-thinning', 'val-thinning', p.edgeThinning, p.edgeThinning.toFixed(2));
    setSlider('ctrl-hub-hierarchy', 'val-hub-hierarchy', p.hubHierarchy, p.hubHierarchy.toFixed(2));
    setSlider('ctrl-synaptic-pulse', 'val-synaptic-pulse', p.synapticPulse, p.synapticPulse.toFixed(2));
    setSlider('ctrl-holo-rings', 'val-holo-rings', p.holoRings, p.holoRings.toFixed(2));
    setSlider('ctrl-depth-atten', 'val-depth-atten', p.depthAttenuation, p.depthAttenuation.toFixed(2));
    setSlider('ctrl-bloom', 'val-bloom', p.bloom, p.bloom.toFixed(2));
    setSlider('ctrl-ambient', 'val-ambient', p.ambientVoid, p.ambientVoid.toFixed(2));
    setSlider('ctrl-edge-width', 'val-edge-width', p.edgeWidth, `${p.edgeWidth.toFixed(2)}×`);
    setSlider('ctrl-fog', 'val-fog', p.fogDensity, p.fogDensity.toFixed(2));
    const budgetPct = Math.round(p.edgeBudget * 100);
    setSlider('ctrl-budget', 'val-budget', budgetPct, `${budgetPct}%`);
    setSlider('ctrl-min-weight', 'val-min-weight', p.minEdgeWeight, p.minEdgeWeight.toFixed(2));

    document.querySelectorAll<HTMLButtonElement>('[data-theme]').forEach((b) => {
      b.classList.toggle('active', b.dataset.theme === p.visualTheme);
    });
    document.querySelectorAll<HTMLButtonElement>('[data-palette]').forEach((b) => {
      b.classList.toggle('active', b.dataset.palette === p.colorPalette);
    });
    document.querySelectorAll<HTMLButtonElement>('[data-blend]').forEach((b) => {
      b.classList.toggle('active', (b.dataset.blend === 'additive') === p.useAdditiveBlending);
    });
    document.querySelectorAll<HTMLButtonElement>('[data-sphere]').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.sphere) === p.sphereStyle);
    });
    const sphereInfo = SPHERE_STYLES.find((s) => s.id === p.sphereStyle) ?? SPHERE_STYLES[1]!;
    byId<HTMLElement>('quick-sphere-label').textContent = sphereInfo.short;
    const dot = byId<HTMLElement>('quick-sphere-dot');
    dot.style.background = sphereInfo.iconBg;
    dot.style.border = sphereInfo.id === 3 ? '1.5px solid #38bdf8' : 'none';

    byId<HTMLButtonElement>('tgl-galaxy').classList.toggle('active', p.galaxiaEstelar);
    byId<HTMLButtonElement>('tgl-labels').classList.toggle('active', p.showLabels);
    byId<HTMLButtonElement>('tgl-lod').classList.toggle('active', p.lodDebug);
    byId<HTMLButtonElement>('tgl-breath').classList.toggle('active', p.breathing);
    byId<HTMLButtonElement>('tgl-pulses').classList.toggle('active', p.showSynapticPulses);
    byId<HTMLButtonElement>('tgl-agx').classList.toggle('active', p.toneMapper === 'agx');
  }

  private restoreDefaults(): void {
    clearSandboxPrefs();
    const def = getDefaultSandboxPrefs();
    this.prefs = def;
    this.engine.updateTheme({
      visualTheme: def.visualTheme,
      colorPalette: def.colorPalette,
      sphereStyle: def.sphereStyle,
      useAdditiveBlending: def.useAdditiveBlending,
      galaxiaEstelar: def.galaxiaEstelar,
      nodeSizeScale: def.nodeSizeScale,
      hubScale: def.hubScale,
      restBrightness: def.restBrightness,
      colorSaturation: def.colorSaturation,
      opacity: def.opacity,
      edgeCurvature: def.edgeCurvature,
      edgeBundling: def.edgeBundling,
      leafOrbit: def.leafOrbit,
      edgeThinning: def.edgeThinning,
      hubHierarchy: def.hubHierarchy,
      synapticPulse: def.synapticPulse,
      holoRings: def.holoRings,
      depthAttenuation: def.depthAttenuation,
      bloom: def.bloom,
      ambientVoid: def.ambientVoid,
      toneMapper: def.toneMapper,
      hdrExposure: 1.08,
      edgeWidth: def.edgeWidth,
      fogDensity: def.fogDensity,
      breathingAmplitude: def.breathing ? 0.24 : 0,
      lodDebug: def.lodDebug,
    });
    this.engine.updateFilters({
      edgeBudget: def.edgeBudget,
      minEdgeWeight: def.minEdgeWeight,
      showLabels: def.showLabels,
      showSynapticPulses: def.showSynapticPulses,
    });
    this.driver.updateConfig({
      ka: def.ka,
      kr: def.kr,
      gamma1: def.gamma1,
      thetaCold: def.thetaCold,
      ktax: def.ktax,
      smallClusterRadialScale: def.smallClusterRadialScale,
      smallClusterCohesion: def.smallClusterCohesion,
    });
    this.syncControlsFromPrefs();
    this.showToast('Defaults restaurados');
  }

  private triggerIncrementalInjection(): void {
    if (!this.dataset) return;
    const result = injectIncrementalNotes(this.dataset, 50);
    this.dataset = result.dataset;
    this.engine.refreshRendererDataset(result.dataset);
    this.engine.updateTheme({ injectPulse: 1.0 });
    this.driver.updateIncremental(
      result.dataset,
      result.modifiedNodeIndices,
      result.newNodeStartIndex,
    );
    this.showToast('+50 notas inyectadas (Evolución Incremental T_i)');
  }

  private toggleSearch(open: boolean): void {
    const modal = byId<HTMLElement>('search-modal');
    const input = byId<HTMLInputElement>('search-input');
    modal.classList.toggle('open', open);
    if (open) {
      input.value = '';
      this.renderSearchResults('');
      setTimeout(() => input.focus(), 20);
    }
  }

  private renderSearchResults(query: string): void {
    const box = byId<HTMLElement>('search-results');
    box.innerHTML = '';
    if (!this.dataset) return;
    const matches = query.trim()
      ? searchNodes(this.dataset, query, 18)
      : this.dataset.nodes.filter((n) => n.isHub).slice(0, 14);

    if (matches.length === 0) {
      box.innerHTML = '<div style="padding:10px;color:#64748b;font-size:11px;">Sin coincidencias</div>';
      return;
    }

    for (let i = 0; i < matches.length; i++) {
      const node = matches[i]!;
      const cl = this.dataset.clusters[node.clusterId];
      const row = document.createElement('div');
      row.className = 'search-row';
      row.innerHTML = `<span>${node.label}</span><span class="search-meta">${cl?.label ?? ''} · ${node.degree}</span>`;
      row.addEventListener('click', () => {
        this.toggleSearch(false);
        this.engine.selectNode(node.index, true);
        this.engine.flyToNode(node.index, 16);
      });
      box.appendChild(row);
    }
  }

  private bindDragAndDrop(): void {
    const overlay = byId<HTMLElement>('drop-overlay');
    let dragDepth = 0;

    const loadFile = async (file: File): Promise<void> => {
      try {
        const text = await file.text();
        const ds = parseSandboxGraphJson(text, file.name);
        this.clearPathState();
        this.selectedIndex = null;
        this.hideNodeCard();
        this.dataset = ds;
        this.engine.setDataset(ds);
        this.renderClusterChips();
        this.showToast(`JSON cargado: ${ds.nodes.length} nodos · ${ds.edges.length} aristas`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'JSON inválido';
        this.showToast(`Error JSON: ${msg}`);
      }
    };

    window.addEventListener('dragenter', (e) => {
      e.preventDefault();
      dragDepth++;
      overlay.classList.add('active');
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) overlay.classList.remove('active');
    });
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      dragDepth = 0;
      overlay.classList.remove('active');
      const file = e.dataTransfer?.files[0];
      if (file) void loadFile(file);
    });

    const fileInput = byId<HTMLInputElement>('json-file-input');
    byId<HTMLButtonElement>('btn-load-json').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (file) void loadFile(file);
      fileInput.value = '';
    });

    // "Cargar índice local": lee un `indice-maestro.json` elegido por el usuario solo en memoria.
    const privateInput = document.getElementById('private-indice-input') as HTMLInputElement | null;
    const privateBtn = document.getElementById('btn-load-private-indice');
    if (privateInput && privateBtn) {
      privateBtn.addEventListener('click', () => privateInput.click());
      privateInput.addEventListener('change', () => {
        const file = privateInput.files?.[0];
        if (file) void loadFile(file);
        privateInput.value = '';
      });
    }
  }

  private showToast(msg: string): void {
    const el = byId<HTMLElement>('toast');
    el.textContent = msg;
    el.classList.add('show');
    if (this.toastTimer !== null) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => el.classList.remove('show'), 2300);
  }

  private bindUI(): void {
    const panel = byId<HTMLElement>('control-panel');
    const btnPanel = byId<HTMLButtonElement>('btn-panel');

    const togglePanel = (forceOpen?: boolean): void => {
      const open = forceOpen !== undefined ? forceOpen : panel.classList.contains('collapsed');
      panel.classList.toggle('collapsed', !open);
      btnPanel.classList.toggle('active', open);
      document.body.classList.toggle('panel-open-mobile', open);
    };

    btnPanel.addEventListener('click', () => togglePanel());
    byId<HTMLElement>('sheet-handle').addEventListener('click', () => togglePanel(false));
    byId<HTMLButtonElement>('btn-reset').addEventListener('click', () => this.engine.resetCamera());
    byId<HTMLButtonElement>('btn-search').addEventListener('click', () => this.toggleSearch(true));

    byId<HTMLButtonElement>('btn-quick-lens').addEventListener('click', () => {
      const cur = this.engine.getFilterState().lensMode ?? 'topics';
      const next = LENS_ORDER[(LENS_ORDER.indexOf(cur) + 1) % LENS_ORDER.length]!;
      this.setLens(next, true);
    });
    byId<HTMLButtonElement>('btn-quick-sphere').addEventListener('click', () => {
      const cur = this.engine.getThemeConfig().sphereStyle ?? 1;
      this.setSphereStyle(((cur + 1) % SPHERE_STYLES.length) as SphereStyle, true);
    });
    byId<HTMLButtonElement>('btn-quick-inject').addEventListener('click', () =>
      this.triggerIncrementalInjection(),
    );

    byId<HTMLButtonElement>('audit-mini').addEventListener('click', () => {
      togglePanel(true);
      document.querySelector<HTMLButtonElement>('[data-tab="fisica"]')?.click();
    });

    document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => {
        document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((b) => {
          b.classList.toggle('active', b === tabBtn);
        });
        document.querySelectorAll<HTMLElement>('.tab-pane').forEach((p) => {
          p.classList.toggle('active', p.id === `tab-${tabBtn.dataset.tab}`);
        });
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-lens]').forEach((b) => {
      b.addEventListener('click', () => this.setLens(b.dataset.lens as LensMode));
    });

    document.querySelectorAll<HTMLButtonElement>('[data-focus]').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll<HTMLButtonElement>('[data-focus]').forEach((x) => {
          x.classList.toggle('active', x === b);
        });
        this.engine.updateFilters({ focusMode: b.dataset.focus as FocusMode });
        this.updateLegendBar();
      });
    });

    byId<HTMLButtonElement>('tgl-hops').addEventListener('click', (e) => {
      const btn = e.currentTarget as HTMLButtonElement;
      const next: 1 | 2 = this.engine.getFilterState().focusHops === 1 ? 2 : 1;
      this.engine.updateFilters({ focusHops: next });
      btn.classList.toggle('active', next === 2);
      const label = btn.querySelector('span');
      if (label) label.textContent = `Saltos: ${next}`;
    });

    byId<HTMLButtonElement>('tgl-radar').addEventListener('click', (e) => {
      const btn = e.currentTarget as HTMLButtonElement;
      const next = !this.engine.getFilterState().radarMode;
      this.engine.updateFilters({ radarMode: next, roiMode: next ? false : this.engine.getFilterState().roiMode });
      btn.classList.toggle('active', next);
      if (next) byId<HTMLButtonElement>('tgl-roi').classList.remove('active');
    });

    byId<HTMLButtonElement>('tgl-roi').addEventListener('click', (e) => {
      const btn = e.currentTarget as HTMLButtonElement;
      const next = !this.engine.getFilterState().roiMode;
      const diag = this.engine.updateFilters({ roiMode: next, radarMode: next ? false : this.engine.getFilterState().radarMode });
      btn.classList.toggle('active', next);
      if (next) byId<HTMLButtonElement>('tgl-radar').classList.remove('active');
      this.renderRoiDiagnostic(diag);
      this.renderClusterChips();
    });

    byId<HTMLButtonElement>('btn-clusters-all').addEventListener('click', () => {
      if (!this.dataset) return;
      for (const c of this.dataset.clusters) {
        c.enabled = true;
        c.roiSelected = false;
      }
      this.renderClusterChips();
      this.renderRoiDiagnostic(this.engine.recomputeFocusMasks());
    });

    // Motor v5
    document.querySelectorAll<HTMLButtonElement>('[data-scale]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll<HTMLButtonElement>('[data-scale]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.loadSyntheticCorpus(Number(btn.dataset.scale));
      });
    });

    byId<HTMLButtonElement>('btn-chaos').addEventListener('click', () => this.driver.resetToChaos(this.seed));
    byId<HTMLButtonElement>('btn-inject').addEventListener('click', () => this.triggerIncrementalInjection());
    byId<HTMLButtonElement>('btn-relax').addEventListener('click', () => this.driver.reheat(0.55));
    byId<HTMLButtonElement>('btn-audit').addEventListener('click', () => this.driver.runAudit());

    const bindSimSlider = (
      id: string,
      valId: string,
      apply: (v: number) => void,
      fmt: (v: number) => string,
      coalesceOpts?: ValueCoalescerOptions,
    ): void => {
      const el = byId<HTMLInputElement>(id);
      const out = byId<HTMLElement>(valId);
      const coalescer = createValueCoalescer<number>(apply, coalesceOpts);
      el.addEventListener('input', () => {
        const v = parseFloat(el.value);
        out.textContent = fmt(v);
        coalescer.schedule(v);
      });
      el.addEventListener('change', () => {
        const v = parseFloat(el.value);
        out.textContent = fmt(v);
        coalescer.schedule(v);
        coalescer.flush();
      });
    };

    bindSimSlider('ctrl-ka', 'val-ka', (ka) => { this.driver.updateConfig({ ka }); this.persistPrefsPatch({ ka }); }, (v) => v.toFixed(2), { minIntervalMs: 32 });
    bindSimSlider('ctrl-kr', 'val-kr', (kr) => { this.driver.updateConfig({ kr }); this.persistPrefsPatch({ kr }); }, (v) => v.toFixed(1), { minIntervalMs: 32 });
    bindSimSlider('ctrl-gamma1', 'val-gamma1', (gamma1) => { this.driver.updateConfig({ gamma1 }); this.persistPrefsPatch({ gamma1 }); }, (v) => v.toFixed(2), { debounceMs: 180 });
    bindSimSlider('ctrl-theta', 'val-theta', (thetaCold) => { this.driver.updateConfig({ thetaCold }); this.persistPrefsPatch({ thetaCold }); }, (v) => v.toFixed(2), { minIntervalMs: 32 });
    bindSimSlider('ctrl-ktax', 'val-ktax', (ktax) => { this.driver.updateConfig({ ktax }); this.persistPrefsPatch({ ktax }); }, (v) => v.toFixed(3), { minIntervalMs: 32 });
    bindSimSlider('ctrl-small-radial', 'val-small-radial', (smallClusterRadialScale) => { this.driver.updateConfig({ smallClusterRadialScale }); this.persistPrefsPatch({ smallClusterRadialScale }); }, (v) => v.toFixed(2), { minIntervalMs: 32 });
    bindSimSlider('ctrl-small-cohesion', 'val-small-cohesion', (smallClusterCohesion) => { this.driver.updateConfig({ smallClusterCohesion }); this.persistPrefsPatch({ smallClusterCohesion }); }, (v) => v.toFixed(2), { minIntervalMs: 32 });

    // Esferas & Red
    document.querySelectorAll<HTMLButtonElement>('[data-sphere]').forEach((b) => {
      b.addEventListener('click', () => this.setSphereStyle(Number(b.dataset.sphere) as SphereStyle));
    });
    document.querySelectorAll<HTMLButtonElement>('[data-theme]').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll<HTMLButtonElement>('[data-theme]').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        const visualTheme = (b.dataset.theme ?? 'obsidian') as VisualThemeId;
        const currentPalette = this.engine.getThemeConfig().colorPalette ?? 'cosmic';
        const keepExplicit = currentPalette === 'holo-neuronal' || currentPalette === 'sinapsis-bio';
        const colorPalette: ColorPaletteMode = keepExplicit
          ? currentPalette
          : visualTheme === 'metallic'
            ? 'metallic'
            : visualTheme === 'obsidian'
              ? 'oklch'
              : 'cosmic';
        const sphereStyle = (visualTheme === 'blackhole' ? 5 : (this.engine.getThemeConfig().sphereStyle === 5 ? 1 : (this.engine.getThemeConfig().sphereStyle ?? 1))) as SphereStyle;
        this.engine.updateTheme({
          visualTheme,
          colorPalette,
          sphereStyle,
        });
        this.persistPrefsPatch({ visualTheme, colorPalette, sphereStyle });
        document.querySelectorAll<HTMLButtonElement>('[data-palette]').forEach((x) => {
          x.classList.toggle('active', x.dataset.palette === colorPalette);
        });
        if (visualTheme === 'blackhole') this.setSphereStyle(5);
        this.showToast(`Tema: ${b.textContent ?? visualTheme}`);
      });
    });
    document.querySelectorAll<HTMLButtonElement>('[data-palette]').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll<HTMLButtonElement>('[data-palette]').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        const colorPalette = (b.dataset.palette ?? 'cosmic') as ColorPaletteMode;
        this.engine.updateTheme({ colorPalette });
        this.persistPrefsPatch({ colorPalette });
        this.showToast(`Paleta: ${b.textContent ?? colorPalette}`);
      });
    });
    byId<HTMLButtonElement>('tgl-galaxy').addEventListener('click', (e) => {
      const next = !this.engine.getThemeConfig().galaxiaEstelar;
      this.engine.updateTheme({ galaxiaEstelar: next });
      this.persistPrefsPatch({ galaxiaEstelar: next });
      (e.currentTarget as HTMLButtonElement).classList.toggle('active', next);
      this.showToast(next ? 'Galaxia Estelar activa' : 'Layout físico restaurado');
    });

    document.querySelectorAll<HTMLButtonElement>('[data-blend]').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll<HTMLButtonElement>('[data-blend]').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        const useAdditiveBlending = b.dataset.blend === 'additive';
        this.engine.updateTheme({ useAdditiveBlending });
        this.persistPrefsPatch({ useAdditiveBlending });
      });
    });

    bindSimSlider('ctrl-node-scale', 'val-node-scale', (nodeSizeScale) => { this.engine.updateTheme({ nodeSizeScale }); this.persistPrefsPatch({ nodeSizeScale }); }, (v) => `${v.toFixed(2)}×`);
    bindSimSlider('ctrl-hub-scale', 'val-hub-scale', (hubScale) => { this.engine.updateTheme({ hubScale }); this.persistPrefsPatch({ hubScale }); }, (v) => `${v.toFixed(2)}×`);
    bindSimSlider('ctrl-brightness', 'val-brightness', (restBrightness) => { this.engine.updateTheme({ restBrightness }); this.persistPrefsPatch({ restBrightness }); }, (v) => v.toFixed(2));
    bindSimSlider('ctrl-saturation', 'val-saturation', (colorSaturation) => { this.engine.updateTheme({ colorSaturation }); this.persistPrefsPatch({ colorSaturation }); }, (v) => `${v.toFixed(2)}×`);
    bindSimSlider('ctrl-opacity', 'val-opacity', (opacity) => { this.engine.updateTheme({ opacity }); this.persistPrefsPatch({ opacity }); }, (v) => v.toFixed(2));
    bindSimSlider('ctrl-curv', 'val-curv', (edgeCurvature) => { this.engine.updateTheme({ edgeCurvature }); this.persistPrefsPatch({ edgeCurvature }); }, (v) => v.toFixed(2));
    bindSimSlider('ctrl-bundling', 'val-bundling', (edgeBundling) => { this.engine.updateTheme({ edgeBundling }); this.persistPrefsPatch({ edgeBundling }); }, (v) => v.toFixed(2));
    bindSimSlider('ctrl-leaf-orbit', 'val-leaf-orbit', (leafOrbit) => { this.engine.updateTheme({ leafOrbit }); this.persistPrefsPatch({ leafOrbit }); }, (v) => v.toFixed(2));
    bindSimSlider('ctrl-thinning', 'val-thinning', (edgeThinning) => { this.engine.updateTheme({ edgeThinning }); this.persistPrefsPatch({ edgeThinning }); }, (v) => v.toFixed(2));
    bindSimSlider('ctrl-hub-hierarchy', 'val-hub-hierarchy', (hubHierarchy) => { this.engine.updateTheme({ hubHierarchy }); this.persistPrefsPatch({ hubHierarchy }); }, (v) => v.toFixed(2));
    bindSimSlider('ctrl-synaptic-pulse', 'val-synaptic-pulse', (synapticPulse) => { this.engine.updateTheme({ synapticPulse }); this.persistPrefsPatch({ synapticPulse }); }, (v) => v.toFixed(2));
    bindSimSlider('ctrl-holo-rings', 'val-holo-rings', (holoRings) => { this.engine.updateTheme({ holoRings }); this.persistPrefsPatch({ holoRings }); }, (v) => v.toFixed(2));
    bindSimSlider('ctrl-depth-atten', 'val-depth-atten', (depthAttenuation) => { this.engine.updateTheme({ depthAttenuation }); this.persistPrefsPatch({ depthAttenuation }); }, (v) => v.toFixed(2));
    bindSimSlider('ctrl-bloom', 'val-bloom', (bloom) => { this.engine.updateTheme({ bloom }); this.persistPrefsPatch({ bloom }); }, (v) => v.toFixed(2));
    bindSimSlider('ctrl-ambient', 'val-ambient', (ambientVoid) => { this.engine.updateTheme({ ambientVoid }); this.persistPrefsPatch({ ambientVoid }); }, (v) => v.toFixed(2));
    bindSimSlider('ctrl-edge-width', 'val-edge-width', (edgeWidth) => { this.engine.updateTheme({ edgeWidth }); this.persistPrefsPatch({ edgeWidth }); }, (v) => `${v.toFixed(2)}×`);
    bindSimSlider('ctrl-fog', 'val-fog', (fogDensity) => { this.engine.updateTheme({ fogDensity }); this.persistPrefsPatch({ fogDensity }); }, (v) => v.toFixed(2));
    bindSimSlider('ctrl-budget', 'val-budget', (pct) => { const edgeBudget = pct / 100; this.engine.updateFilters({ edgeBudget }); this.persistPrefsPatch({ edgeBudget }); }, (v) => `${Math.round(v)}%`);
    bindSimSlider('ctrl-min-weight', 'val-min-weight', (minEdgeWeight) => { this.engine.updateFilters({ minEdgeWeight }); this.persistPrefsPatch({ minEdgeWeight }); }, (v) => v.toFixed(2));

    byId<HTMLButtonElement>('tgl-labels').addEventListener('click', (e) => {
      const next = !this.engine.getFilterState().showLabels;
      this.engine.updateFilters({ showLabels: next });
      this.persistPrefsPatch({ showLabels: next });
      (e.currentTarget as HTMLButtonElement).classList.toggle('active', next);
    });
    byId<HTMLButtonElement>('tgl-lod').addEventListener('click', (e) => {
      const next = !this.engine.getThemeConfig().lodDebug;
      this.engine.updateTheme({ lodDebug: next });
      this.persistPrefsPatch({ lodDebug: next });
      (e.currentTarget as HTMLButtonElement).classList.toggle('active', next);
    });
    byId<HTMLButtonElement>('tgl-breath').addEventListener('click', (e) => {
      const next = this.engine.getThemeConfig().breathingAmplitude <= 0;
      this.engine.updateTheme({ breathingAmplitude: next ? 0.24 : 0 });
      this.persistPrefsPatch({ breathing: next });
      (e.currentTarget as HTMLButtonElement).classList.toggle('active', next);
    });
    byId<HTMLButtonElement>('tgl-pulses').addEventListener('click', (e) => {
      const next = !this.engine.getFilterState().showSynapticPulses;
      this.engine.updateFilters({ showSynapticPulses: next });
      this.persistPrefsPatch({ showSynapticPulses: next });
      (e.currentTarget as HTMLButtonElement).classList.toggle('active', next);
    });
    byId<HTMLButtonElement>('tgl-agx').addEventListener('click', (e) => {
      const next = this.prefs.toneMapper === 'agx' ? 'peak' : 'agx';
      this.engine.updateTheme({ toneMapper: next });
      this.persistPrefsPatch({ toneMapper: next });
      (e.currentTarget as HTMLButtonElement).classList.toggle('active', next === 'agx');
    });

    byId<HTMLButtonElement>('btn-restore-defaults').addEventListener('click', () => this.restoreDefaults());

    // Acciones de tarjeta de neurona
    byId<HTMLButtonElement>('nc-close').addEventListener('click', () => this.engine.selectNode(null, false));
    byId<HTMLButtonElement>('nc-btn-enter').addEventListener('click', () => {
      if (this.selectedIndex !== null) this.engine.flyToNode(this.selectedIndex, 12);
    });
    byId<HTMLButtonElement>('nc-btn-pin').addEventListener('click', () => {
      if (this.selectedIndex !== null) this.engine.togglePinNode(this.selectedIndex);
    });
    byId<HTMLButtonElement>('nc-btn-path').addEventListener('click', () => {
      if (this.selectedIndex === null) return;
      this.pathStartIdx = this.selectedIndex;
      this.waitingPathB = true;
      this.renderNodeCard(this.selectedIndex);
      this.showToast('Toca la neurona destino B para trazar ruta A → B');
    });

    // Buscador modal + atajos del sandbox
    const searchModal = byId<HTMLElement>('search-modal');
    const searchInput = byId<HTMLInputElement>('search-input');
    searchModal.addEventListener('click', (e) => {
      if (e.target === searchModal) this.toggleSearch(false);
    });
    searchInput.addEventListener('input', () => this.renderSearchResults(searchInput.value));
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.toggleSearch(false);
      if (e.key === 'Enter' && this.dataset) {
        const first = searchNodes(this.dataset, searchInput.value, 1)[0];
        if (first) {
          this.toggleSearch(false);
          this.engine.selectNode(first.index, true);
          this.engine.flyToNode(first.index, 16);
        }
      }
    });

    window.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        this.toggleSearch(true);
        return;
      }
      if ((e.target as HTMLElement | null)?.tagName === 'INPUT') return;
      if (e.key === '/') {
        e.preventDefault();
        this.toggleSearch(true);
      } else if (e.key === 'Escape') {
        this.toggleSearch(false);
        this.clearPathState();
        this.engine.selectNode(null, false);
      }
    });
  }
}

new SandboxApp();
