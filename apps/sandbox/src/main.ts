import './styles.css';
import {
  BarnesHutWorkerDriver,
  COSMIC_PALETTE_HEX,
  ConnectomeEngine,
  EdgeRelationType,
  METALLIC_PALETTE_HEX,
  NodeFlag,
  STELLAR_PALETTE_HEX,
  getNodeConnections,
  renderMatCapPreview,
  searchNodes,
  type AuditReport,
  type ColorPaletteMode,
  type EdgeRelationTypeValue,
  type FocusMode,
  type GraphDataset,
  type GraphNode,
  type LayoutMode,
  type LensMode,
  type NoteClassType,
  type RoiBridgeDiagnostic,
  type SimulationState,
  type SphereStyle,
} from '@core-graph';
import {
  generateOrganicCorpus,
  injectIncrementalNotes,
  parseJsonGraphDataset,
  type TagMaterializationStats,
  type TagNodeMode,
} from './corpus';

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
  { id: 6, short: 'Estelar', name: 'Estelar Galáctico', iconBg: 'radial-gradient(circle, #fffbeb 0%, #f5b041 42%, #2563eb 78%, transparent 100%)' },
];

const LENS_ORDER: readonly LensMode[] = ['topics', 'recency', 'bridges', 'density'];
const LENS_LABELS: Record<LensMode, string> = {
  topics: 'Temas',
  recency: 'Recencia',
  bridges: 'Puentes',
  density: 'Densidad',
};

const CLASS_META: ReadonlyArray<{ id: NoteClassType; label: string; color: string }> = [
  { id: 'source_chat', label: 'Chats', color: '#60a5fa' },
  { id: 'personal_note', label: 'Escritos', color: '#e879f9' },
  { id: 'concept', label: 'Conceptos', color: '#34d399' },
  { id: 'moc', label: 'MOCs', color: '#facc15' },
  { id: 'synthesis', label: 'Síntesis', color: '#fb923c' },
  { id: 'entity', label: 'Entidades', color: '#38bdf8' },
  { id: 'project', label: 'Proyectos', color: '#a78bfa' },
  { id: 'tag', label: '#Tags', color: '#2dd4bf' },
  { id: 'future_concept', label: 'Futuros [[?]]', color: '#94a3b8' },
];

const RELATION_META: ReadonlyArray<{ id: EdgeRelationTypeValue; label: string; color: string }> = [
  { id: EdgeRelationType.CONTINUES, label: 'continues', color: '#22d3ee' },
  { id: EdgeRelationType.CONCEPTS, label: 'concepts', color: '#34d399' },
  { id: EdgeRelationType.SOURCES, label: 'sources', color: '#fbbf24' },
  { id: EdgeRelationType.RELATED, label: 'related', color: '#a78bfa' },
  { id: EdgeRelationType.PARENT, label: 'parent', color: '#60a5fa' },
  { id: EdgeRelationType.TAG, label: '#tag', color: '#2dd4bf' },
  { id: EdgeRelationType.ENTITIES, label: 'entities', color: '#f472b6' },
  { id: EdgeRelationType.PROJECT, label: 'project', color: '#fb923c' },
  { id: EdgeRelationType.CONTRADICTS, label: 'contradicts', color: '#fb7185' },
];

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Elemento faltante en sandbox: #${id}`);
  return el as T;
}

class SandboxApp {
  private readonly engine: ConnectomeEngine;
  private readonly driver: BarnesHutWorkerDriver;
  private dataset: GraphDataset | null = null;

  private seed = 202650;
  private currentScale = 5000;
  private tagNodeMode: TagNodeMode = 'classic';
  private tagEdgeWeight = 0.65;
  private hideSources = false;
  private hiddenClasses = new Set<NoteClassType>();
  private relationFilter: EdgeRelationTypeValue | 'all' = 'all';
  private layoutMode: LayoutMode = 'organic';
  private lastJsonSource: { text: string; fileName: string } | null = null;
  private selectedIndex: number | null = null;
  private pathStartIdx: number | null = null;
  private waitingPathB = false;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    const viewport = byId<HTMLDivElement>('viewport');

    this.engine = new ConnectomeEngine({
      container: viewport,
      preferredBackend: 'webgl2',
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
      createWorker: () =>
        new Worker(
          new URL('../../../packages/core-graph/src/simulation/simulation.worker.ts', import.meta.url),
          { type: 'module' },
        ),
      callbacks: {
        onCommunitiesReady: (ds, q) => {
          this.dataset = ds;
          this.engine.getRenderer()?.uploadDataset(ds);
          this.engine.recomputeFocusMasks();
          this.renderClusterChips();
          this.updateLegendBar();
          this.setAuditSingle('q', q.toFixed(2), q >= 0.4 ? 'good' : q >= 0.25 ? 'mid' : 'low');
          this.driver.start();
        },
        onPositionsUpdated: (_ds, state) => {
          this.engine.syncPositionsToRenderer();
          this.setPhysStatus(state);
        },
        onHebUpdated: () => {
          this.engine.syncPositionsToRenderer();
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
    this.bindDragAndDrop();
    this.setSphereStyle(1, false);
    this.loadSyntheticCorpus(this.currentScale);
    this.engine.startLoop();
  }

  private loadSyntheticCorpus(scale: number): void {
    this.lastJsonSource = null;
    this.currentScale = scale;
    this.clearPathState();
    this.selectedIndex = null;
    this.hideNodeCard();
    const { dataset: ds, tagStats } = generateOrganicCorpus(scale, this.seed, {
      mode: this.tagNodeMode,
      edgeWeight: this.tagEdgeWeight,
    });
    this.dataset = ds;
    this.setPhysStatus('running');
    this.engine.setDataset(ds);
    this.renderClusterChips();
    this.renderClassChips();
    this.renderRelationChips();
    this.renderBreadcrumbs();
    this.updateLegendBar();
    this.renderTagExperimentStats(tagStats);
  }

  private reloadActiveSource(): void {
    if (this.lastJsonSource) {
      const { dataset: ds, tagStats } = parseJsonGraphDataset(
        this.lastJsonSource.text,
        this.lastJsonSource.fileName,
        {
          mode: this.tagNodeMode,
          edgeWeight: this.tagEdgeWeight,
          hideSources: this.hideSources,
        },
      );
      this.clearPathState();
      this.selectedIndex = null;
      this.hideNodeCard();
      this.dataset = ds;
      this.setPhysStatus('running');
      this.engine.setDataset(ds);
      this.renderClusterChips();
      this.renderClassChips();
      this.renderRelationChips();
      this.renderBreadcrumbs();
      this.updateLegendBar();
      this.renderTagExperimentStats(tagStats);
    } else {
      this.loadSyntheticCorpus(this.currentScale);
    }
  }

  private applyClassAndRelationFilters(): void {
    this.engine.updateFilters({
      hiddenClasses: Array.from(this.hiddenClasses),
      relationFilter: this.relationFilter,
    });
    this.renderClassChips();
    this.renderRelationChips();
    this.updateLegendBar();
  }

  private renderClassChips(): void {
    const box = byId<HTMLElement>('class-chips');
    box.innerHTML = '';
    if (!this.dataset) return;
    const counts = new Map<NoteClassType, number>();
    for (const n of this.dataset.nodes) {
      const cls: NoteClassType = n.noteClass ?? 'other';
      counts.set(cls, (counts.get(cls) ?? 0) + 1);
    }
    for (const item of CLASS_META) {
      const cnt = counts.get(item.id) ?? 0;
      if (cnt === 0) continue;
      const isOff = this.hiddenClasses.has(item.id);
      const btn = document.createElement('button');
      btn.className = 'chip' + (isOff ? ' off' : '');
      btn.innerHTML = `<span class="dot" style="background:${item.color}"></span><span>${item.label}</span><span class="cnt">${cnt}</span>`;
      btn.addEventListener('click', () => {
        if (this.hiddenClasses.has(item.id)) this.hiddenClasses.delete(item.id);
        else this.hiddenClasses.add(item.id);
        document.querySelectorAll<HTMLButtonElement>('[data-class-preset]').forEach((b) => b.classList.remove('active'));
        this.applyClassAndRelationFilters();
      });
      box.appendChild(btn);
    }
  }

  private renderRelationChips(): void {
    const box = byId<HTMLElement>('relation-chips');
    box.innerHTML = '';
    if (!this.dataset) return;
    const relArr = this.dataset.buffers.edgeRelationType;
    const counts = new Map<number, number>();
    for (let e = 0; e < relArr.length; e++) {
      const r = relArr[e]!;
      counts.set(r, (counts.get(r) ?? 0) + 1);
    }
    for (const item of RELATION_META) {
      const cnt = counts.get(item.id) ?? 0;
      if (cnt === 0) continue;
      const isSel = this.relationFilter === item.id;
      const btn = document.createElement('button');
      btn.className = 'chip' + (isSel ? ' roi-on' : this.relationFilter !== 'all' ? ' off' : '');
      btn.innerHTML = `<span class="dot" style="background:${item.color}"></span><span>${item.label}</span><span class="cnt">${cnt}</span>`;
      btn.addEventListener('click', () => {
        this.relationFilter = this.relationFilter === item.id ? 'all' : item.id;
        this.applyClassAndRelationFilters();
      });
      box.appendChild(btn);
    }
  }

  private setTagNodeMode(mode: TagNodeMode, announce = false): void {
    this.tagNodeMode = mode;
    const labels: Record<TagNodeMode, string> = {
      off: '#Tags: OFF',
      classic: '#Tags: Clásico',
      selective: '#Tags: Selectivo',
    };
    byId<HTMLElement>('quick-tags-label').textContent = labels[mode];
    byId<HTMLButtonElement>('btn-quick-tags').classList.toggle('active', mode !== 'off');
    document.querySelectorAll<HTMLButtonElement>('[data-tag-mode]').forEach((b) => {
      b.classList.toggle('active', b.dataset.tagMode === mode);
    });
    this.reloadActiveSource();
    if (announce) this.showToast(`Experimento ${labels[mode]}`);
  }

  private renderTagExperimentStats(st: TagMaterializationStats): void {
    const box = byId<HTMLElement>('tag-exp-diag');
    if (st.mode === 'off') {
      box.className = 'diag-box visible';
      box.textContent = 'Tags como nodos: OFF (solo afinidad implícita; sin super-hubs artificiales).';
      return;
    }
    const modeLabel = st.mode === 'classic' ? 'Clásico (todos)' : 'Selectivo (sin dom/fmt)';
    const risk = st.maxTagDegree >= 400 ? ' · ⚠ Riesgo de colapso gravitatorio' : '';
    box.className = 'diag-box visible' + (st.maxTagDegree < 400 ? ' ok' : '');
    box.textContent = `${modeLabel}: +${st.tagNodesAdded} esferas #tag · +${st.tagEdgesAdded.toLocaleString()} aristas · grado máx #tag: ${st.maxTagDegree}${st.skippedUmbrellaTags > 0 ? ` (${st.skippedUmbrellaTags} paraguas omitidos)` : ''}${risk}`;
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
      node.domain === 'Tag'
        ? 'Tag (#tag)'
        : (fl & NodeFlag.HUB) !== 0
          ? 'Hub / MOC'
          : (fl & NodeFlag.FUTURE) !== 0
            ? 'Concepto [[?]]'
            : (fl & NodeFlag.BRIDGE) !== 0
              ? 'Bisagra / Puente'
              : 'Nota';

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
    bar.innerHTML = '<span class="crumb-sep">Ruta:</span>';
    items.forEach((idx, i) => {
      if (i > 0) {
        const sep = document.createElement('span');
        sep.className = 'crumb-sep';
        sep.textContent = '›';
        bar.appendChild(sep);
      }
      const btn = document.createElement('button');
      btn.className = 'crumb-btn' + (idx === this.selectedIndex ? ' current' : '');
      btn.textContent = this.dataset?.nodes[idx]?.label ?? `#${idx}`;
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
    bar.innerHTML = '<span style="color:#38bdf8;font-weight:700">A→B:</span>';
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

    const palMode = this.engine.getThemeConfig().colorPalette ?? 'cosmic';
    const palHex =
      palMode === 'cosmic'
        ? COSMIC_PALETTE_HEX
        : palMode === 'metallic'
          ? METALLIC_PALETTE_HEX
          : palMode === 'stellar'
            ? STELLAR_PALETTE_HEX
            : null;

    for (let k = 0; k < this.dataset.clusters.length; k++) {
      const c = this.dataset.clusters[k]!;
      const displayHex = palHex ? palHex[k % palHex.length]! : c.colorHex;
      const btn = document.createElement('button');
      btn.className =
        'chip' +
        (c.enabled === false ? ' off' : '') +
        (isRoi && c.roiSelected ? ' roi-on' : '');
      btn.innerHTML = `<span class="dot" style="background:${displayHex}"></span><span>${c.label}</span><span class="cnt">${c.memberCount}</span>`;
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
    if (filters.relationFilter !== undefined && filters.relationFilter !== 'all') {
      const meta = RELATION_META.find((r) => r.id === filters.relationFilter);
      if (meta) {
        bar.innerHTML = `<span>Relación 3D:</span><span class="grad-chip" style="background:${meta.color}"></span><b>${meta.label}</b>`;
        return;
      }
    }

    const lens = filters.lensMode ?? 'topics';
    if (lens === 'topics') {
      const pm = this.engine.getThemeConfig().colorPalette ?? 'cosmic';
      const grad =
        pm === 'cosmic'
          ? 'linear-gradient(90deg,#D91E36,#E07800,#009E73,#1D56E8,#7A28E6)'
          : pm === 'metallic'
            ? 'linear-gradient(90deg,#D49B2A,#C4452B,#1B8E78,#2B62B8,#8C9EB5)'
            : pm === 'stellar'
              ? 'linear-gradient(90deg,#1E3A8A,#2563EB,#38BDF8,#F5B041,#FEF3C7)'
              : 'linear-gradient(90deg,#38bdf8,#a855f7,#f43f5e,#34d399,#facc15)';
      const lbl =
        pm === 'cosmic'
          ? 'Cósmica'
          : pm === 'metallic'
            ? 'Metálica'
            : pm === 'stellar'
              ? (this.layoutMode === 'galactic' ? 'Galaxia Estelar' : 'Estelar HR')
              : 'OKLCH';
      bar.innerHTML = `<span>Lente: Temas</span><span class="grad-chip" style="background:${grad}"></span><span>${lbl}</span>`;
    } else if (lens === 'recency') {
      bar.innerHTML = `<span>Antigua</span><span class="grad-chip" style="background:linear-gradient(90deg,#3d38b8,#2eb8db,#ffa329,#fff5d6)"></span><span>Reciente</span>`;
    } else if (lens === 'bridges') {
      bar.innerHTML = `<span>Intrazona</span><span class="grad-chip" style="background:linear-gradient(90deg,#293347,#facc15)"></span><span>Bisagra</span>`;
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
    this.engine.updateTheme({ sphereStyle: id });
    const info = SPHERE_STYLES[id]!;
    byId<HTMLElement>('quick-sphere-label').textContent = info.short;
    const dot = byId<HTMLElement>('quick-sphere-dot');
    dot.style.background = info.iconBg;
    dot.style.border = info.id === 3 ? '1.5px solid #38bdf8' : info.id === 5 ? '1.5px solid #D91E36' : info.id === 6 ? '1.5px solid #F5B041' : 'none';
    byId<HTMLButtonElement>('btn-theme-blackhole').classList.toggle('primary', id === 5);
    byId<HTMLButtonElement>('btn-theme-galactic').classList.toggle(
      'primary',
      id === 6 && this.layoutMode === 'galactic',
    );
    document.querySelectorAll<HTMLButtonElement>('[data-sphere]').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.sphere) === id);
    });
    if (announce) this.showToast(`Esfera: ${info.name}`);
  }

  private setLayoutMode(mode: LayoutMode, announce = true): void {
    this.layoutMode = mode;
    document.querySelectorAll<HTMLButtonElement>('[data-layout]').forEach((b) => {
      b.classList.toggle('active', b.dataset.layout === mode);
    });
    byId<HTMLButtonElement>('btn-theme-galactic').classList.toggle(
      'primary',
      this.engine.getThemeConfig().sphereStyle === 6 && mode === 'galactic',
    );
    this.driver.updateConfig({ layoutMode: mode });
    this.updateLegendBar();
    if (announce) {
      this.showToast(
        mode === 'galactic'
          ? '✦ Organización: Galaxia Espiral 3D (morfando brazos logarítmicos…)'
          : 'Organización: Conectoma Orgánico 3D',
      );
    }
  }

  private triggerIncrementalInjection(): void {
    if (!this.dataset) return;
    const result = injectIncrementalNotes(this.dataset, 50);
    this.dataset = result.dataset;
    this.engine.getRenderer()?.uploadDataset(result.dataset);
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
        this.lastJsonSource = { text, fileName: file.name };
        const { dataset: ds, tagStats } = parseJsonGraphDataset(text, file.name, {
          mode: this.tagNodeMode,
          edgeWeight: this.tagEdgeWeight,
          hideSources: this.hideSources,
        });
        this.clearPathState();
        this.selectedIndex = null;
        this.hideNodeCard();
        this.dataset = ds;
        this.engine.setDataset(ds);
        this.renderClusterChips();
        this.renderClassChips();
        this.renderRelationChips();
        this.renderTagExperimentStats(tagStats);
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
    byId<HTMLButtonElement>('btn-reset').addEventListener('click', () => this.engine.resetCamera(260));
    byId<HTMLButtonElement>('btn-search').addEventListener('click', () => this.toggleSearch(true));

    byId<HTMLButtonElement>('btn-classes-all').addEventListener('click', () => {
      this.hiddenClasses.clear();
      document.querySelectorAll<HTMLButtonElement>('[data-class-preset]').forEach((b) => {
        b.classList.toggle('active', b.dataset.classPreset === 'all');
      });
      this.applyClassAndRelationFilters();
    });
    document.querySelectorAll<HTMLButtonElement>('[data-class-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const preset = btn.dataset.classPreset;
        this.hiddenClasses.clear();
        if (preset === 'distilled') {
          this.hiddenClasses.add('source_chat');
        } else if (preset === 'writings') {
          this.hiddenClasses.add('source_chat');
          this.hiddenClasses.add('synthesis');
          this.hiddenClasses.add('project');
        }
        document.querySelectorAll<HTMLButtonElement>('[data-class-preset]').forEach((b) => {
          b.classList.toggle('active', b === btn);
        });
        this.applyClassAndRelationFilters();
      });
    });
    byId<HTMLButtonElement>('btn-rel-all').addEventListener('click', () => {
      this.relationFilter = 'all';
      this.applyClassAndRelationFilters();
    });

    byId<HTMLButtonElement>('btn-quick-tags').addEventListener('click', () => {
      const order: readonly TagNodeMode[] = ['off', 'classic', 'selective'];
      const next = order[(order.indexOf(this.tagNodeMode) + 1) % order.length]!;
      this.setTagNodeMode(next, true);
    });
    document.querySelectorAll<HTMLButtonElement>('[data-tag-mode]').forEach((b) => {
      b.addEventListener('click', () => this.setTagNodeMode(b.dataset.tagMode as TagNodeMode, true));
    });
    const tagWeightInput = byId<HTMLInputElement>('ctrl-tag-weight');
    const tagWeightVal = byId<HTMLElement>('val-tag-weight');
    tagWeightInput.addEventListener('input', () => {
      this.tagEdgeWeight = parseFloat(tagWeightInput.value);
      tagWeightVal.textContent = this.tagEdgeWeight.toFixed(2);
    });
    tagWeightInput.addEventListener('change', () => {
      if (this.tagNodeMode !== 'off') this.reloadActiveSource();
    });
    byId<HTMLButtonElement>('tgl-hide-sources').addEventListener('click', (e) => {
      this.hideSources = !this.hideSources;
      (e.currentTarget as HTMLButtonElement).classList.toggle('active', this.hideSources);
      if (this.lastJsonSource) this.reloadActiveSource();
      else this.showToast('Importa indice.json para filtrar 90_Fuentes');
    });

    byId<HTMLButtonElement>('btn-quick-lens').addEventListener('click', () => {
      const cur = this.engine.getFilterState().lensMode ?? 'topics';
      const next = LENS_ORDER[(LENS_ORDER.indexOf(cur) + 1) % LENS_ORDER.length]!;
      this.setLens(next, true);
    });
    byId<HTMLButtonElement>('btn-quick-sphere').addEventListener('click', () => {
      const cur = this.engine.getThemeConfig().sphereStyle ?? 0;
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
    document.querySelectorAll<HTMLButtonElement>('[data-layout]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.setLayoutMode(btn.dataset.layout as LayoutMode, true);
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-scale]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll<HTMLButtonElement>('[data-scale]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.loadSyntheticCorpus(Number(btn.dataset.scale));
      });
    });

    byId<HTMLButtonElement>('btn-chaos').addEventListener('click', () => this.driver.resetToChaos());
    byId<HTMLButtonElement>('btn-inject').addEventListener('click', () => this.triggerIncrementalInjection());
    byId<HTMLButtonElement>('btn-relax').addEventListener('click', () => this.driver.reheat(0.55));
    byId<HTMLButtonElement>('btn-audit').addEventListener('click', () => this.driver.runAudit());

    const bindSimSlider = (
      id: string,
      valId: string,
      apply: (v: number) => void,
      fmt: (v: number) => string,
    ): void => {
      const el = byId<HTMLInputElement>(id);
      const out = byId<HTMLElement>(valId);
      el.addEventListener('input', () => {
        const v = parseFloat(el.value);
        out.textContent = fmt(v);
        apply(v);
      });
    };

    bindSimSlider('ctrl-ka', 'val-ka', (ka) => this.driver.updateConfig({ ka }), (v) => v.toFixed(2));
    bindSimSlider('ctrl-kr', 'val-kr', (kr) => this.driver.updateConfig({ kr }), (v) => v.toFixed(1));
    bindSimSlider('ctrl-gamma1', 'val-gamma1', (gamma1) => this.driver.updateConfig({ gamma1 }), (v) => v.toFixed(2));
    bindSimSlider('ctrl-theta', 'val-theta', (thetaCold) => this.driver.updateConfig({ thetaCold }), (v) => v.toFixed(2));
    bindSimSlider('ctrl-ktax', 'val-ktax', (ktax) => this.driver.updateConfig({ ktax }), (v) => v.toFixed(3));

    // Esferas & Red
    document.querySelectorAll<HTMLButtonElement>('[data-sphere]').forEach((b) => {
      b.addEventListener('click', () => this.setSphereStyle(Number(b.dataset.sphere) as SphereStyle));
    });
    document.querySelectorAll<HTMLButtonElement>('[data-blend]').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll<HTMLButtonElement>('[data-blend]').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        this.engine.updateTheme({ useAdditiveBlending: b.dataset.blend === 'additive' });
      });
    });

    bindSimSlider('ctrl-node-scale', 'val-node-scale', (nodeSizeScale) => this.engine.updateTheme({ nodeSizeScale }), (v) => `${v.toFixed(2)}×`);
    bindSimSlider('ctrl-hub-scale', 'val-hub-scale', (hubScale) => this.engine.updateTheme({ hubScale }), (v) => `${v.toFixed(2)}×`);
    byId<HTMLButtonElement>('btn-theme-blackhole').addEventListener('click', () => {
      const nextBh = this.engine.getThemeConfig().sphereStyle !== 5;
      if (nextBh) {
        this.setSphereStyle(5, false);
        const curPal = this.engine.getThemeConfig().colorPalette ?? 'cosmic';
        const targetPal: ColorPaletteMode = curPal === 'oklch' ? 'cosmic' : curPal;
        this.engine.updateTheme({
          colorPalette: targetPal,
          coreGradient: 0.88,
          restBrightness: 0.78,
          hdrCoreSoften: 1.15,
          colorSaturation: 1.45,
          nodeSizeScale: 1.25,
          hubScale: 1.30,
        });
        byId<HTMLInputElement>('ctrl-core-grad').value = '0.88';
        byId<HTMLElement>('val-core-grad').textContent = '0.88';
        byId<HTMLInputElement>('ctrl-brightness').value = '0.78';
        byId<HTMLElement>('val-brightness').textContent = '0.78';
        byId<HTMLInputElement>('ctrl-hdr-soften').value = '1.15';
        byId<HTMLElement>('val-hdr-soften').textContent = '1.15';
        byId<HTMLInputElement>('ctrl-saturation').value = '1.45';
        byId<HTMLElement>('val-saturation').textContent = '1.45×';
        byId<HTMLInputElement>('ctrl-node-scale').value = '1.25';
        byId<HTMLElement>('val-node-scale').textContent = '1.25×';
        byId<HTMLInputElement>('ctrl-hub-scale').value = '1.30';
        byId<HTMLElement>('val-hub-scale').textContent = '1.30×';
        document.querySelectorAll<HTMLButtonElement>('[data-palette]').forEach((x) => {
          x.classList.toggle('active', x.dataset.palette === targetPal);
        });
        this.renderClusterChips();
        this.updateLegendBar();
        this.showToast('⚫ Tema Agujeros Negros activado (contraste hilos ↔ núcleos oscuros)');
      } else {
        this.setSphereStyle(1, false);
        this.engine.updateTheme({ nodeSizeScale: 1.0, hubScale: 1.0, restBrightness: 0.38 });
        byId<HTMLInputElement>('ctrl-node-scale').value = '1.00';
        byId<HTMLElement>('val-node-scale').textContent = '1.00×';
        byId<HTMLInputElement>('ctrl-hub-scale').value = '1.00';
        byId<HTMLElement>('val-hub-scale').textContent = '1.00×';
        byId<HTMLInputElement>('ctrl-brightness').value = '0.38';
        byId<HTMLElement>('val-brightness').textContent = '0.38';
        this.showToast('Esferas restauradas a Luz');
      }
    });

    byId<HTMLButtonElement>('btn-theme-galactic').addEventListener('click', () => {
      const isActive =
        this.engine.getThemeConfig().sphereStyle === 6 && this.layoutMode === 'galactic';
      if (!isActive) {
        this.setLayoutMode('galactic', false);
        this.setSphereStyle(6, false);
        this.engine.updateTheme({
          colorPalette: 'stellar',
          useAdditiveBlending: true,
          coreGradient: 0.84,
          restBrightness: 0.44,
          hdrCoreSoften: 1.18,
          colorSaturation: 1.24,
          opacity: 0.84,
          edgeWidth: 0.72,
          edgeCurvature: 1.15,
          fogDensity: 0.34,
          nodeSizeScale: 1.05,
          hubScale: 1.15,
        });
        byId<HTMLInputElement>('ctrl-core-grad').value = '0.84';
        byId<HTMLElement>('val-core-grad').textContent = '0.84';
        byId<HTMLInputElement>('ctrl-brightness').value = '0.44';
        byId<HTMLElement>('val-brightness').textContent = '0.44';
        byId<HTMLInputElement>('ctrl-hdr-soften').value = '1.18';
        byId<HTMLElement>('val-hdr-soften').textContent = '1.18';
        byId<HTMLInputElement>('ctrl-saturation').value = '1.24';
        byId<HTMLElement>('val-saturation').textContent = '1.24×';
        byId<HTMLInputElement>('ctrl-opacity').value = '0.84';
        byId<HTMLElement>('val-opacity').textContent = '0.84';
        byId<HTMLInputElement>('ctrl-edge-width').value = '0.72';
        byId<HTMLElement>('val-edge-width').textContent = '0.72×';
        byId<HTMLInputElement>('ctrl-curv').value = '1.15';
        byId<HTMLElement>('val-curv').textContent = '1.15';
        byId<HTMLInputElement>('ctrl-fog').value = '0.34';
        byId<HTMLElement>('val-fog').textContent = '0.34';
        byId<HTMLInputElement>('ctrl-node-scale').value = '1.05';
        byId<HTMLElement>('val-node-scale').textContent = '1.05×';
        byId<HTMLInputElement>('ctrl-hub-scale').value = '1.15';
        byId<HTMLElement>('val-hub-scale').textContent = '1.15×';
        document.querySelectorAll<HTMLButtonElement>('[data-palette]').forEach((x) => {
          x.classList.toggle('active', x.dataset.palette === 'stellar');
        });
        document.querySelectorAll<HTMLButtonElement>('[data-blend]').forEach((x) => {
          x.classList.toggle('active', x.dataset.blend === 'additive');
        });
        this.renderClusterChips();
        this.updateLegendBar();
        this.engine.resetCamera(400);
        this.showToast('✦ Tema Galaxia Estelar activado (espiral 3D + espectro HR + difracción JWST)');
      } else {
        this.setLayoutMode('organic', false);
        this.setSphereStyle(1, false);
        this.engine.updateTheme({
          colorPalette: 'cosmic',
          restBrightness: 0.38,
          nodeSizeScale: 1.0,
          hubScale: 1.0,
        });
        document.querySelectorAll<HTMLButtonElement>('[data-palette]').forEach((x) => {
          x.classList.toggle('active', x.dataset.palette === 'cosmic');
        });
        this.renderClusterChips();
        this.updateLegendBar();
        this.showToast('Restaurado a Conectoma Orgánico 3D');
      }
    });

    document.querySelectorAll<HTMLButtonElement>('[data-palette]').forEach((b) => {
      b.addEventListener('click', () => {
        const mode = b.dataset.palette as ColorPaletteMode;
        document.querySelectorAll<HTMLButtonElement>('[data-palette]').forEach((x) => {
          x.classList.toggle('active', x === b);
        });
        this.engine.updateTheme({ colorPalette: mode });
        this.renderClusterChips();
        this.updateLegendBar();
        const label =
          mode === 'cosmic'
            ? 'Cósmica (cero pastel)'
            : mode === 'metallic'
              ? 'Metálica'
              : mode === 'stellar'
                ? 'Estelar HR (galáctica)'
                : 'OKLCH';
        this.showToast(`Paleta: ${label}`);
      });
    });
    bindSimSlider('ctrl-core-grad', 'val-core-grad', (coreGradient) => this.engine.updateTheme({ coreGradient }), (v) => v.toFixed(2));
    bindSimSlider('ctrl-brightness', 'val-brightness', (restBrightness) => this.engine.updateTheme({ restBrightness }), (v) => v.toFixed(2));
    bindSimSlider('ctrl-hdr-soften', 'val-hdr-soften', (hdrCoreSoften) => this.engine.updateTheme({ hdrCoreSoften }), (v) => v.toFixed(2));
    bindSimSlider('ctrl-saturation', 'val-saturation', (colorSaturation) => this.engine.updateTheme({ colorSaturation }), (v) => `${v.toFixed(2)}×`);
    bindSimSlider('ctrl-opacity', 'val-opacity', (opacity) => this.engine.updateTheme({ opacity }), (v) => v.toFixed(2));
    bindSimSlider('ctrl-edge-width', 'val-edge-width', (edgeWidth) => this.engine.updateTheme({ edgeWidth }), (v) => `${v.toFixed(2)}×`);
    bindSimSlider('ctrl-edge-hier', 'val-edge-hier', (edgeHierarchy) => this.engine.updateTheme({ edgeHierarchy }), (v) => v.toFixed(2));
    bindSimSlider('ctrl-edge-cvar', 'val-edge-cvar', (edgeColorVar) => this.engine.updateTheme({ edgeColorVar }), (v) => v.toFixed(2));
    bindSimSlider('ctrl-curv', 'val-curv', (edgeCurvature) => this.engine.updateTheme({ edgeCurvature }), (v) => v.toFixed(2));
    bindSimSlider('ctrl-fog', 'val-fog', (fogDensity) => this.engine.updateTheme({ fogDensity }), (v) => v.toFixed(2));
    bindSimSlider('ctrl-budget', 'val-budget', (pct) => this.engine.updateFilters({ edgeBudget: pct / 100 }), (v) => `${Math.round(v)}%`);
    bindSimSlider('ctrl-min-weight', 'val-min-weight', (minEdgeWeight) => this.engine.updateFilters({ minEdgeWeight }), (v) => v.toFixed(2));

    byId<HTMLButtonElement>('tgl-labels').addEventListener('click', (e) => {
      const next = !this.engine.getFilterState().showLabels;
      this.engine.updateFilters({ showLabels: next });
      (e.currentTarget as HTMLButtonElement).classList.toggle('active', next);
    });
    byId<HTMLButtonElement>('tgl-lod').addEventListener('click', (e) => {
      const next = !this.engine.getThemeConfig().lodDebug;
      this.engine.updateTheme({ lodDebug: next });
      (e.currentTarget as HTMLButtonElement).classList.toggle('active', next);
    });
    byId<HTMLButtonElement>('tgl-breath').addEventListener('click', (e) => {
      const next = this.engine.getThemeConfig().breathingAmplitude <= 0;
      this.engine.updateTheme({ breathingAmplitude: next ? 0.24 : 0 });
      (e.currentTarget as HTMLButtonElement).classList.toggle('active', next);
    });
    byId<HTMLButtonElement>('tgl-pulses').addEventListener('click', (e) => {
      const next = !this.engine.getFilterState().showSynapticPulses;
      this.engine.updateFilters({ showSynapticPulses: next });
      (e.currentTarget as HTMLButtonElement).classList.toggle('active', next);
    });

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
