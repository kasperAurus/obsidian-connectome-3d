import {
  BarnesHutWorkerDriver,
  ConnectomeEngine,
  FallbackMainThreadDriver,
  NodeFlag,
  createValueCoalescer,
  getNodeConnections,
  renderMatCapPreview,
  searchNodes,
  ONTOLOGY_CLASSES,
  TYPED_PREDICATES,
  type AuditReport,
  type FocusMode,
  type GraphDataset,
  type GraphNode,
  type ISimulationDriver,
  type LensMode,
  type RoiBridgeDiagnostic,
  type SimulationState,
  type ColorPaletteMode,
  type SphereStyle,
  type TopologySimConfig,
  type ValueCoalescerOptions,
  type VisualThemeId,
} from '@core-graph';
import { ItemView, Menu, Platform, Scope, type TAbstractFile, type TFile, type WorkspaceLeaf } from 'obsidian';
import { INLINE_WORKER_CODE } from 'virtual:connectome-worker';
import {
  applyBinaryLayoutToDataset,
  loadBinaryLayoutCache,
  saveBinaryLayoutCache,
} from './layout-cache';
import type { ConnectomePluginSettings } from './main';
import { buildIncrementalVaultUpdate, buildVaultGraphDataset } from './vault-graph';

export const VIEW_TYPE_CONNECTOME = 'connectome-3d-graph-view';
const PLUGIN_VERSION = 'v0.3.1';

type DrawerTabId = 'lentes' | 'motor' | 'esferas' | 'red';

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
const LENS_NAMES: Record<LensMode, string> = {
  topics: 'Temas',
  recency: 'Recencia',
  bridges: 'Puentes',
  density: 'Densidad',
  classes: 'Clases',
};

export interface ConnectomeViewHost {
  cachePath: string;
  getSettings: () => ConnectomePluginSettings;
  saveSettings: (patch: Partial<ConnectomePluginSettings>) => Promise<void>;
}

/**
 * Vista nativa de Obsidian (`ItemView`) compatible con iOS (`WKWebView`) y escritorio:
 * - Layout 100% relativo al contenedor (sin `100dvh` ni `position: fixed`, prefijo `.c3d-*`)
 * - Panel completo de 4 pestañas (Lentes, Motor, Esferas, Red) con paridad total v4 + v5
 * - Web Worker matemático v5 inline vía `Blob` con fallback automático en hilo principal
 * - Persistencia binaria (`vault.adapter.writeBinary`) sin inflar `data.json`
 * - Atajos acotados a `this.scope` y sincronización con la nota activa de Obsidian
 */
export class ConnectomeGraphView extends ItemView {
  private readonly host: ConnectomeViewHost;
  private engine: ConnectomeEngine | null = null;
  private driver: ISimulationDriver | null = null;
  private dataset: GraphDataset | null = null;
  private workerResponded = false;
  private workerFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private settingsSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private incrementalSyncTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingSettingsPatch: Partial<ConnectomePluginSettings> = {};

  private selectedIdx: number | null = null;
  private pathStartIdx: number | null = null;
  private waitingPathB = false;
  private lastSavedAt = 0;

  // Referencias HUD acotadas a `this.contentEl`
  private physDotEl: HTMLElement | null = null;
  private physLabelEl: HTMLElement | null = null;
  private fpsEl: HTMLElement | null = null;
  private nodeCountEl: HTMLElement | null = null;
  private lensBtnEl: HTMLButtonElement | null = null;
  private sphereBtnEl: HTMLButtonElement | null = null;
  private sphereDotEl: HTMLElement | null = null;
  private gearBtnEl: HTMLButtonElement | null = null;

  private drawerEl: HTMLElement | null = null;
  private tabButtons = new Map<DrawerTabId, HTMLButtonElement>();
  private tabPanes = new Map<DrawerTabId, HTMLElement>();
  private lensSegButtons = new Map<LensMode, HTMLButtonElement>();
  private focusSegButtons = new Map<FocusMode, HTMLButtonElement>();
  private sphereSegButtons = new Map<SphereStyle, HTMLButtonElement>();
  private blendSegButtons = new Map<'chromatic' | 'additive', HTMLButtonElement>();

  private tglRadarEl: HTMLButtonElement | null = null;
  private tglRoiEl: HTMLButtonElement | null = null;

  private roiDiagEl: HTMLElement | null = null;
  private chipsEl: HTMLElement | null = null;
  private matcapCanvasEl: HTMLCanvasElement | null = null;

  private trailBarEl: HTMLElement | null = null;
  private pathBarEl: HTMLElement | null = null;
  private legendBarEl: HTMLElement | null = null;
  private auditMsEl: HTMLElement | null = null;
  private auditMiniEls: Record<'q' | 'rho' | 'r10' | 'hsep', { val: HTMLElement; dot: HTMLElement }> | null = null;
  private auditBoxEls: Record<'q' | 'rho' | 'r10' | 'hsep', { val: HTMLElement; dot: HTMLElement }> | null = null;

  private nodeCardEl: HTMLElement | null = null;
  private searchOverlayEl: HTMLElement | null = null;
  private searchInputEl: HTMLInputElement | null = null;
  private searchResultsEl: HTMLElement | null = null;
  private toastEl: HTMLElement | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(leaf: WorkspaceLeaf, host: ConnectomeViewHost) {
    super(leaf);
    this.host = host;
    this.scope = new Scope(this.app.scope);
  }

  public override getViewType(): string {
    return VIEW_TYPE_CONNECTOME;
  }

  public override getDisplayText(): string {
    return 'Connectome 3D';
  }

  public override getIcon(): string {
    return 'git-fork';
  }

  public override async onOpen(): Promise<void> {
    const container = this.contentEl;
    container.empty();
    container.addClass('c3d-view-container');

    const settings = this.host.getSettings();

    // Contenedor dedicado al canvas 3D + overlay de etiquetas
    const stageEl = container.createDiv({ cls: 'c3d-stage' });
    this.buildHud(container, settings);
    this.registerScopedShortcuts();

    this.engine = new ConnectomeEngine({
      container: stageEl,
      preferredBackend: 'webgl2',
      iosLeftEdgeGuardPx: Platform.isIosApp ? 20 : 0,
      theme: {
        sphereStyle: settings.sphereStyle,
        nodeSizeScale: settings.nodeSizeScale,
        hubScale: settings.hubScale,
        restBrightness: settings.restBrightness,
        colorSaturation: settings.colorSaturation,
        opacity: settings.opacity,
        useAdditiveBlending: settings.useAdditiveBlending,
        fogDensity: settings.fogDensity,
        edgeCurvature: settings.edgeCurvature,
        edgeBundling: settings.edgeBundling ?? 0.68,
        leafOrbit: settings.leafOrbit ?? 0.80,
        edgeThinning: settings.edgeThinning ?? 0.70,
        breathingAmplitude: settings.breathingEnabled ? 0.24 : 0,
        lodDebug: settings.lodDebug,
        visualTheme: settings.visualTheme ?? 'cosmic',
        galaxiaEstelar: settings.galaxiaEstelar ?? false,
        colorPalette: settings.colorPalette ?? (settings.visualTheme === 'metallic' ? 'metallic' : 'cosmic'),
        hubHierarchy: settings.hubHierarchy ?? 0.60,
        synapticPulse: settings.synapticPulse ?? 0.45,
        holoRings: settings.holoRings ?? 0.50,
        depthAttenuation: settings.depthAttenuation ?? 0.45,
        bloom: settings.bloom ?? 0.40,
        ambientVoid: settings.ambientVoid ?? 0.38,
        bloomThreshold: settings.bloomThreshold ?? 0.85,
        hdrExposure: 1.08,
        toneMapper: settings.toneMapper ?? 'peak',
        edgeWidth: 0.72,
        edgeHierarchy: 0.72,
        edgeColorVar: 0.55,
        hdrCoreSoften: 1.05,
        coreGradient: 0.78,
        baseDpr: 2.0,
      },
      filters: {
        lensMode: settings.lensMode,
        focusMode: settings.focusMode,
        focusHops: settings.focusHops,
        showLabels: settings.showLabels,
        edgeBudget: settings.edgeBudget,
        minEdgeWeight: settings.minEdgeWeight,
        showSynapticPulses: settings.showSynapticPulses,
      },
      callbacks: {
        onOpenNote: (node, options) => {
          const targetPath = node.hostRef ?? node.id;
          void this.app.workspace.openLinkText(targetPath, '', Boolean(options?.openInNewLeaf));
        },
        onSelectNode: (node) => this.handleNodeSelected(node),
        onOpenNodeMenu: ({ node, clientX, clientY }) =>
          this.openNodeContextMenu(node, clientX, clientY),
        onPinNodeChange: (node, pinned) => {
          this.showToast(pinned ? `Anclado: ${node.label}` : `Desanclado: ${node.label}`);
          if (this.selectedIdx === node.index) this.renderNodeCard(node.index);
        },
        onMetrics: (m) => {
          if (this.fpsEl) {
            this.fpsEl.textContent = m.fps > 0 ? `${m.fps}` : '--';
            this.fpsEl.toggleClass('is-mid', m.fps >= 30 && m.fps < 50);
            this.fpsEl.toggleClass('is-low', m.fps > 0 && m.fps < 30);
          }
          if (this.nodeCountEl) this.nodeCountEl.textContent = `${m.totalNodes}n`;
          this.updateSimStatus(m.simulationState);
        },
        onError: (err, ctx) => {
          console.error(`[Connectome 3D:${ctx}]`, err);
          this.showToast(`Error: ${err.message}`);
        },
      },
    });

    try {
      const renderer = await this.engine.initializeWebGL2(true);
      const atlas = renderer.getMatCapAtlasCanvas();
      if (atlas && this.matcapCanvasEl) {
        renderMatCapPreview(atlas, this.matcapCanvasEl);
      }
      this.engine.startLoop();

      let indiceMeta: GraphDataset['indiceMeta'];
      try {
        const indicePath = '00_Meta/index/indice.json';
        if (await this.app.vault.adapter.exists(indicePath)) {
          const raw = await this.app.vault.adapter.read(indicePath);
          const parsed = JSON.parse(raw) as {
            schema_version?: string | number;
            schemaVersion?: string | number;
            generated_at?: string;
            generatedAt?: string;
            node_count?: number;
            nodeCount?: number;
            edge_count?: number;
            edgeCount?: number;
          };
          indiceMeta = {
            schemaVersion: parsed.schema_version ?? parsed.schemaVersion,
            generatedAt: parsed.generated_at ?? parsed.generatedAt,
            nodeCount: parsed.node_count ?? parsed.nodeCount,
            edgeCount: parsed.edge_count ?? parsed.edgeCount,
          };
        }
      } catch {
        indiceMeta = undefined;
      }

      const ds = buildVaultGraphDataset(this.app, { hideSources: settings.hideSources, indiceMeta });
      this.dataset = ds;
      if (this.nodeCountEl) this.nodeCountEl.textContent = `${ds.nodes.length}n`;

      let hasSnapshot = false;
      try {
        const cached = await loadBinaryLayoutCache(this.app.vault.adapter, this.host.cachePath);
        if (cached) {
          hasSnapshot = applyBinaryLayoutToDataset(ds, cached);
        }
      } catch (err) {
        console.warn('[Connectome 3D] No se pudo leer caché binario:', err);
      }

      // Subir dataset al renderer inmediatamente para garantizar visualización en el 1er frame
      this.engine.setDataset(ds);
      this.renderClusterChips();
      this.updateLegendBar();

      // Conectar motor topológico (Web Worker inline con fallback automático si Electron/CSP lo bloquea)
      this.attachSimulationWithFallback(hasSnapshot, this.buildSimConfig(settings));

      // Forzar resize tras layout inicial de Obsidian
      requestAnimationFrame(() => this.engine?.resize());
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[Connectome 3D:onOpen]', err);
      container.createDiv({
        cls: 'c3d-error',
        text: `Error iniciando Connectome 3D: ${msg}`,
      });
      return;
    }

    // Sincronizar cuando el usuario abre una nota en Obsidian
    this.registerEvent(
      this.app.workspace.on('file-open', (file: TFile | null) => {
        if (!file || !this.host.getSettings().syncActiveNote) return;
        this.focusFileInGraph(file);
      }),
    );

    // Evolución incremental automática (T_i) cuando se crean, editan, renombran o enlazan notas
    const scheduleIncremental = (file?: TAbstractFile): void => {
      if (file && !file.path.endsWith('.md')) return;
      if (file && (file.path.startsWith('00_Meta/') || file.path.startsWith('_pipeline/'))) return;
      this.scheduleIncrementalVaultSync();
    };
    this.registerEvent(this.app.vault.on('create', (f) => scheduleIncremental(f)));
    this.registerEvent(this.app.vault.on('delete', (f) => scheduleIncremental(f)));
    this.registerEvent(this.app.vault.on('rename', (f) => scheduleIncremental(f)));
    this.registerEvent(this.app.metadataCache.on('resolved', () => this.scheduleIncrementalVaultSync()));
  }

  private buildSimConfig(settings: ConnectomePluginSettings): Partial<TopologySimConfig> {
    return {
      ka: settings.ka,
      kr: settings.kr,
      gamma1: settings.gamma1,
      thetaCold: settings.thetaCold,
      ktax: settings.ktax,
      smallClusterRadialScale: settings.smallClusterRadialScale ?? 0.58,
      smallClusterCohesion: settings.smallClusterCohesion ?? 1.55,
    };
  }

  private attachSimulationWithFallback(
    hasSnapshot: boolean,
    simConfig: Partial<TopologySimConfig>,
  ): void {
    this.workerResponded = false;
    if (this.workerFallbackTimer !== null) {
      clearTimeout(this.workerFallbackTimer);
      this.workerFallbackTimer = null;
    }

    const driverCallbacks = {
      onCommunitiesReady: (updatedDs: GraphDataset, q: number) => {
        this.workerResponded = true;
        if (this.workerFallbackTimer !== null) {
          clearTimeout(this.workerFallbackTimer);
          this.workerFallbackTimer = null;
        }
        this.dataset = updatedDs;
        this.engine?.refreshRendererDataset(updatedDs);
        this.engine?.recomputeFocusMasks();
        this.renderClusterChips();
        this.updateLegendBar();
        this.setAuditMetric('q', q.toFixed(2), q >= 0.4 ? 'good' : q >= 0.25 ? 'mid' : 'low');
        this.driver?.start();
      },
      onPositionsUpdated: (_updatedDs: GraphDataset, state: SimulationState) => {
        this.engine?.syncPositionsToRenderer(state);
        this.updateSimStatus(state);
        if (state === 'settled') {
          void this.persistBinaryCache(false);
        }
      },
      onHebUpdated: () => {
        this.engine?.syncControlPointsToRenderer();
      },
      onAuditReport: (report: AuditReport) => this.renderAudit(report),
      onError: (err: Error) => {
        console.warn('[Connectome 3D:Worker] Error, cambiando a motor local:', err);
        this.switchToMainThreadFallback(hasSnapshot, simConfig);
      },
    };

    try {
      const workerDriver = new BarnesHutWorkerDriver({
        createWorker: () => createInlineBlobWorker(),
        config: simConfig,
        hasSnapshot,
        callbacks: driverCallbacks,
      });
      this.driver = workerDriver;
      this.engine?.attachSimulationDriver(workerDriver);

      const settingsNow = this.host.getSettings();
      const timeoutMs =
        settingsNow.workerTimeoutMs > 0
          ? settingsNow.workerTimeoutMs
          : Platform.isIosApp
            ? 4500
            : 1500;
      this.workerFallbackTimer = setTimeout(() => {
        this.workerFallbackTimer = null;
        if (!this.workerResponded && this.dataset) {
          console.warn(`[Connectome 3D] Worker sin respuesta tras ${timeoutMs}ms, activando fallback local.`);
          this.switchToMainThreadFallback(hasSnapshot, simConfig);
        }
      }, timeoutMs);
    } catch (err) {
      console.warn('[Connectome 3D] Blob Worker no disponible, activando fallback local:', err);
      this.switchToMainThreadFallback(hasSnapshot, simConfig);
    }
  }

  private switchToMainThreadFallback(
    hasSnapshot: boolean,
    simConfig: Partial<TopologySimConfig>,
  ): void {
    if (!this.dataset || !this.engine) return;
    if (this.driver instanceof FallbackMainThreadDriver) return;
    const fallback = new FallbackMainThreadDriver({
      config: simConfig,
      hasSnapshot,
      callbacks: {
        onCommunitiesReady: (updatedDs, q) => {
          this.dataset = updatedDs;
          this.engine?.refreshRendererDataset(updatedDs);
          this.engine?.recomputeFocusMasks();
          this.renderClusterChips();
          this.updateLegendBar();
          this.setAuditMetric('q', q.toFixed(2), q >= 0.4 ? 'good' : q >= 0.25 ? 'mid' : 'low');
          this.driver?.start();
        },
        onPositionsUpdated: (_updatedDs, state) => {
          this.engine?.syncPositionsToRenderer(state);
          this.updateSimStatus(state);
          if (state === 'settled') {
            void this.persistBinaryCache(false);
          }
        },
        onHebUpdated: () => {
          this.engine?.syncControlPointsToRenderer();
        },
        onAuditReport: (report) => this.renderAudit(report),
      },
    });
    this.driver = fallback;
    this.engine.attachSimulationDriver(fallback);
  }

  public override onResize(): void {
    this.engine?.resize();
  }

  public override async onClose(): Promise<void> {
    if (this.toastTimer !== null) {
      clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
    if (this.workerFallbackTimer !== null) {
      clearTimeout(this.workerFallbackTimer);
      this.workerFallbackTimer = null;
    }
    if (this.incrementalSyncTimer !== null) {
      clearTimeout(this.incrementalSyncTimer);
      this.incrementalSyncTimer = null;
    }
    if (this.settingsSaveTimer !== null) {
      clearTimeout(this.settingsSaveTimer);
      this.settingsSaveTimer = null;
      await this.flushPendingSettings();
    }
    await this.persistBinaryCache(true);
    this.engine?.dispose();
    this.engine = null;
    this.driver = null;
    this.dataset = null;
  }

  private queueSaveSettings(patch: Partial<ConnectomePluginSettings>): void {
    this.pendingSettingsPatch = { ...this.pendingSettingsPatch, ...patch };
    if (this.settingsSaveTimer !== null) clearTimeout(this.settingsSaveTimer);
    this.settingsSaveTimer = setTimeout(() => {
      this.settingsSaveTimer = null;
      void this.flushPendingSettings();
    }, 280);
  }

  private async flushPendingSettings(): Promise<void> {
    const patch = this.pendingSettingsPatch;
    this.pendingSettingsPatch = {};
    if (Object.keys(patch).length > 0) {
      await this.host.saveSettings(patch);
    }
  }

  private async persistBinaryCache(force: boolean): Promise<void> {
    if (!this.dataset) return;
    const now = Date.now();
    if (!force && now - this.lastSavedAt < 4000) return;
    this.lastSavedAt = now;
    try {
      await saveBinaryLayoutCache(this.app.vault.adapter, this.host.cachePath, this.dataset);
    } catch (err) {
      console.warn('[Connectome 3D] Error guardando caché binario:', err);
    }
  }

  private scheduleIncrementalVaultSync(): void {
    if (this.incrementalSyncTimer !== null) clearTimeout(this.incrementalSyncTimer);
    this.incrementalSyncTimer = setTimeout(() => {
      this.incrementalSyncTimer = null;
      this.runIncrementalVaultSync();
    }, 1800);
  }

  private runIncrementalVaultSync(): void {
    if (!this.dataset || !this.engine) return;
    const hideSources = this.host.getSettings().hideSources;
    const diff = buildIncrementalVaultUpdate(this.app, this.dataset, { hideSources });
    if (!diff.hasStructuralChanges) return;

    this.dataset = diff.dataset;
    this.engine.refreshRendererDataset(diff.dataset);
    this.engine.updateTheme({ injectPulse: 1.0 });

    if (this.driver?.updateIncremental) {
      this.driver.updateIncremental(
        diff.dataset,
        diff.modifiedNodeIndices,
        diff.newNodeStartIndex,
      );
    } else {
      this.engine.setDataset(diff.dataset);
    }

    this.renderClusterChips();
    this.updateLegendBar();
    if (this.nodeCountEl) this.nodeCountEl.textContent = `${diff.dataset.nodes.length}n`;
    this.showToast(
      `Evolución T_i: +${diff.newCount} nuevas · ${diff.changedCount} actualizadas`,
    );
  }

  private openNodeContextMenu(node: GraphNode, clientX: number, clientY: number): void {
    if (!this.dataset || !this.engine) return;
    const idx = node.index;
    const fl = this.dataset.buffers.nodeFlags[idx] ?? 0;
    const isPinned = (fl & NodeFlag.PINNED) !== 0;

    const menu = new Menu();
    menu.addItem((item) =>
      item
        .setTitle('Abrir nota')
        .setIcon('file-text')
        .onClick(() => {
          const target = node.hostRef ?? node.id;
          void this.app.workspace.openLinkText(target, '', false);
        }),
    );
    menu.addItem((item) =>
      item
        .setTitle('Abrir en nueva pestaña')
        .setIcon('file-plus')
        .onClick(() => {
          const target = node.hostRef ?? node.id;
          void this.app.workspace.openLinkText(target, '', true);
        }),
    );
    menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle('Entrar / Volar aquí')
        .setIcon('compass')
        .onClick(() => {
          this.engine?.selectNode(idx, true);
          this.engine?.flyToNode(idx, 12);
        }),
    );
    menu.addItem((item) =>
      item
        .setTitle('Aislar vecindario')
        .setIcon('network')
        .onClick(() => {
          this.setFocusMode('neighborhood');
          this.engine?.selectNode(idx, true);
        }),
    );
    menu.addItem((item) =>
      item
        .setTitle('Trazar ruta A→B desde aquí')
        .setIcon('route')
        .onClick(() => {
          this.pathStartIdx = idx;
          this.waitingPathB = true;
          this.engine?.selectNode(idx, true);
          this.renderNodeCard(idx);
          this.showToast('Toca la nota destino B para trazar ruta A→B');
        }),
    );
    menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle(isPinned ? 'Soltar posición 3D' : 'Anclar posición 3D')
        .setIcon('pin')
        .onClick(() => this.engine?.togglePinNode(idx)),
    );

    menu.showAtPosition({ x: clientX, y: clientY });
  }

  private focusFileInGraph(file: TFile): void {
    if (!this.dataset || !this.engine) return;
    const idx = this.dataset.nodes.findIndex((n) => n.hostRef === file.path || n.id === file.path);
    if (idx >= 0) {
      this.engine.selectNode(idx, true);
    }
  }

  private registerScopedShortcuts(): void {
    this.scope?.register([], '/', (ev) => {
      const target = ev.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      ev.preventDefault();
      this.toggleSearch(true);
    });
    this.scope?.register(['Mod'], 'k', (ev) => {
      ev.preventDefault();
      this.toggleSearch(true);
    });
    this.scope?.register([], 'Escape', () => {
      this.toggleSearch(false);
      this.clearPath();
      this.engine?.selectNode(null, false);
    });
  }

  private toggleDrawer(forceOpen?: boolean): void {
    const drawer = this.drawerEl;
    if (!drawer) return;
    const open = forceOpen !== undefined ? forceOpen : drawer.hasClass('is-collapsed');
    drawer.toggleClass('is-collapsed', !open);
    this.gearBtnEl?.toggleClass('is-active', open);
    this.contentEl.toggleClass('c3d-drawer-open', open);
  }

  private selectTab(tabId: DrawerTabId): void {
    this.tabButtons.forEach((btn, id) => btn.toggleClass('is-active', id === tabId));
    this.tabPanes.forEach((pane, id) => pane.toggleClass('is-active', id === tabId));
  }

  private setLens(mode: LensMode, announce = false): void {
    this.engine?.updateFilters({ lensMode: mode });
    if (this.lensBtnEl) this.lensBtnEl.textContent = LENS_NAMES[mode];
    this.lensSegButtons.forEach((btn, id) => btn.toggleClass('is-active', id === mode));
    this.updateLegendBar();
    this.queueSaveSettings({ lensMode: mode });
    if (announce) this.showToast(`Lente: ${LENS_NAMES[mode]}`);
  }

  private setSphereStyle(id: SphereStyle, announce = false): void {
    this.engine?.updateTheme({
      sphereStyle: id,
      visualTheme: id === 5 ? 'blackhole' : (this.engine.getThemeConfig().visualTheme === 'blackhole' ? 'cosmic' : this.engine.getThemeConfig().visualTheme),
    });
    const info = SPHERE_STYLES.find((s) => s.id === id) ?? SPHERE_STYLES[1]!;
    if (this.sphereBtnEl) {
      const lbl = this.sphereBtnEl.querySelector('.c3d-sphere-label');
      if (lbl) lbl.textContent = info.short;
    }
    if (this.sphereDotEl) {
      this.sphereDotEl.style.background = info.iconBg;
      this.sphereDotEl.style.border = info.id === 3 ? '1.5px solid #38bdf8' : 'none';
    }
    this.sphereSegButtons.forEach((btn, key) => btn.toggleClass('is-active', key === id));
    this.queueSaveSettings({ sphereStyle: id });
    if (announce) this.showToast(`Esfera: ${info.name}`);
  }

  private setFocusMode(mode: FocusMode): void {
    this.focusSegButtons.forEach((btn, key) => btn.toggleClass('is-active', key === mode));
    this.engine?.updateFilters({ focusMode: mode });
    this.updateLegendBar();
    this.queueSaveSettings({ focusMode: mode });
  }

  private setBlendMode(additive: boolean): void {
    this.blendSegButtons.get('chromatic')?.toggleClass('is-active', !additive);
    this.blendSegButtons.get('additive')?.toggleClass('is-active', additive);
    this.engine?.updateTheme({ useAdditiveBlending: additive });
    this.queueSaveSettings({ useAdditiveBlending: additive });
  }

  private handleNodeSelected(node: GraphNode | null): void {
    if (!node) {
      this.selectedIdx = null;
      this.nodeCardEl?.removeClass('is-open');
      this.renderBreadcrumbs();
      this.updateLegendBar();
      return;
    }

    if (this.waitingPathB && this.pathStartIdx !== null && node.index !== this.pathStartIdx) {
      this.waitingPathB = false;
      const res = this.engine?.findPath(this.pathStartIdx, node.index);
      if (res?.found) {
        this.showToast(`Ruta A→B hallada: ${res.hops} saltos`);
      } else {
        this.showToast('Sin ruta conectada entre ambas notas');
      }
      this.renderPathBar();
    }

    this.selectedIdx = node.index;
    this.renderNodeCard(node.index);
    this.renderBreadcrumbs();
    this.updateLegendBar();
  }

  private clearPath(): void {
    this.pathStartIdx = null;
    this.waitingPathB = false;
    this.engine?.clearPath();
    this.renderPathBar();
    this.updateLegendBar();
  }

  private renderBreadcrumbs(): void {
    const bar = this.trailBarEl;
    if (!bar || !this.dataset || !this.engine) return;
    const items = this.engine.getBreadcrumbs();
    bar.empty();
    if (items.length === 0) {
      bar.removeClass('is-open');
      return;
    }
    bar.addClass('is-open');
    bar.createSpan({ cls: 'c3d-sep', text: 'Ruta:' });
    for (let i = 0; i < items.length; i++) {
      const idx = items[i]!;
      if (i > 0) bar.createSpan({ cls: 'c3d-sep', text: '›' });
      const btn = bar.createEl('button', {
        cls: 'c3d-crumb-btn' + (idx === this.selectedIdx ? ' is-current' : ''),
        text: this.dataset.nodes[idx]?.label ?? `#${idx}`,
      });
      this.registerDomEvent(btn, 'click', () => {
        this.engine?.selectNode(idx, false);
        this.engine?.flyToNode(idx, 16);
      });
    }
  }

  private renderPathBar(): void {
    const bar = this.pathBarEl;
    if (!bar || !this.dataset || !this.engine) return;
    const nodes = this.engine.getFilterState().pathNodeIndices ?? [];
    bar.empty();
    if (nodes.length < 2) {
      bar.removeClass('is-open');
      return;
    }
    bar.addClass('is-open');
    bar.createSpan({ cls: 'c3d-path-tag', text: 'A→B:' });
    for (let i = 0; i < nodes.length; i++) {
      const idx = nodes[i]!;
      if (i > 0) bar.createSpan({ cls: 'c3d-sep', text: '→' });
      const btn = bar.createEl('button', {
        cls: 'c3d-crumb-btn',
        text: this.dataset.nodes[idx]?.label ?? `#${idx}`,
      });
      this.registerDomEvent(btn, 'click', () => this.engine?.flyToNode(idx, 16));
    }
    const closeBtn = bar.createEl('button', { cls: 'c3d-icon-close', text: '×' });
    this.registerDomEvent(closeBtn, 'click', () => this.clearPath());
  }

  private updateLegendBar(): void {
    const bar = this.legendBarEl;
    if (!bar || !this.engine) return;
    const filters = this.engine.getFilterState();
    const pathLen = filters.pathNodeIndices?.length ?? 0;

    bar.empty();
    if (pathLen >= 2) {
      bar.createSpan({ text: 'Pathfinder A→B' });
      const grad = bar.createSpan({ cls: 'c3d-grad-chip' });
      grad.style.background = 'linear-gradient(90deg,#22d3ee,#facc15)';
      bar.createSpan({ text: `${pathLen - 1} saltos` });
      return;
    }
    if (filters.focusNodeIndex !== null && filters.focusMode === 'neighborhood') {
      bar.createSpan({ cls: 'c3d-dir-in', text: '← Entrantes' });
      bar.createSpan({ text: '·' });
      bar.createSpan({ cls: 'c3d-dir-out', text: '→ Salientes' });
      bar.createSpan({ text: '·' });
      bar.createSpan({ cls: 'c3d-dir-bi', text: '⇄ Mutuos' });
      return;
    }

    const lens = filters.lensMode ?? 'topics';
    if (lens === 'topics') {
      bar.createSpan({ text: 'Temas' });
      const grad = bar.createSpan({ cls: 'c3d-grad-chip' });
      grad.style.background = 'linear-gradient(90deg,#38bdf8,#a855f7,#f43f5e,#34d399,#facc15)';
      bar.createSpan({ text: 'OKLCH' });
    } else if (lens === 'recency') {
      bar.createSpan({ text: 'Antigua' });
      const grad = bar.createSpan({ cls: 'c3d-grad-chip' });
      grad.style.background = 'linear-gradient(90deg,#3d38b8,#2eb8db,#ffa329,#fff5d6)';
      bar.createSpan({ text: 'Reciente' });
    } else if (lens === 'bridges') {
      bar.createSpan({ text: 'Intrazona' });
      const grad = bar.createSpan({ cls: 'c3d-grad-chip' });
      grad.style.background = 'linear-gradient(90deg,#293347,#facc15)';
      bar.createSpan({ text: 'Bisagra' });
    } else if (lens === 'classes') {
      bar.createSpan({ text: 'Clases / Origen' });
      const grad = bar.createSpan({ cls: 'c3d-grad-chip' });
      grad.style.background = 'linear-gradient(90deg,#facc15,#38bdf8,#a855f7,#f97316,#2dd4bf,#f43f5e,#94a3b8)';
      bar.createSpan({ text: '7 clases' });
    } else {
      bar.createSpan({ text: 'Semilla' });
      const grad = bar.createSpan({ cls: 'c3d-grad-chip' });
      grad.style.background = 'linear-gradient(90deg,#3d8fbd,#33d69e,#fac73d)';
      bar.createSpan({ text: 'MOC / Densa' });
    }
  }

  private renderNodeCard(idx: number): void {
    const card = this.nodeCardEl;
    if (!card || !this.dataset) return;
    const node = this.dataset.nodes[idx];
    if (!node) return;
    const b = this.dataset.buffers;
    const cid = b.nodeClusterIds[idx]!;
    const cl = this.dataset.clusters[cid];
    const fl = b.nodeFlags[idx] ?? 0;

    card.empty();
    card.addClass('is-open');

    const head = card.createDiv({ cls: 'c3d-card-head' });
    const titleWrap = head.createDiv({ cls: 'c3d-card-title' });
    const dot = titleWrap.createSpan({ cls: 'c3d-dot' });
    dot.style.background = cl?.colorHex ?? '#38bdf8';
    titleWrap.createSpan({ text: node.label });

    const closeBtn = head.createEl('button', { cls: 'c3d-icon-close', text: '✕' });
    this.registerDomEvent(closeBtn, 'click', () => this.engine?.selectNode(null, false));

    const typeLabel =
      (fl & NodeFlag.HUB) !== 0
        ? 'Hub / MOC'
        : (fl & NodeFlag.FUTURE) !== 0
          ? 'Concepto [[?]]'
          : (fl & NodeFlag.BRIDGE) !== 0
            ? 'Bisagra / Puente'
            : 'Nota';

    const sub = card.createDiv({ cls: 'c3d-card-sub' });
    const classLabel = node.ontologyClass ? `clase:${node.ontologyClass}` : typeLabel;
    const registroLabel = node.registro ? ` · reg:${node.registro}` : '';
    const subtipoLabel = node.subtipo ? ` · ${node.subtipo}` : '';
    const registryLabel = node.registryId ? ` · id:${node.registryId}` : '';
    sub.textContent = `${cid === 15 ? 'Enjambre [[?]]' : (cl?.label ?? `Campo L${cid + 1}`)} · ${classLabel}${registroLabel}${subtipoLabel}${registryLabel}`;

    if (node.sourceId || node.sourceSha256 || this.dataset.indiceMeta) {
      const prov = card.createDiv({ cls: 'c3d-card-sub' });
      const sha = node.sourceSha256 ? node.sourceSha256.slice(0, 12) : '—';
      const idx = this.dataset.indiceMeta?.nodeCount != null ? ` · índice ${this.dataset.indiceMeta.nodeCount}n` : '';
      prov.textContent = `Fuente: ${node.sourceId ?? '—'} · sha ${sha}${idx}`;
    }

    const stats = card.createDiv({ cls: 'c3d-card-stats' });
    const addStat = (label: string, val: string): void => {
      const box = stats.createDiv({ cls: 'c3d-stat' });
      box.createSpan({ text: label });
      box.createEl('strong', { text: val });
    };
    addStat('Masa', (b.nodeMasses[idx] ?? 1).toFixed(2));
    addStat('Grado', String(node.degree));
    addStat('Puente', `${Math.round((b.nodeBridgeScore[idx] ?? 0) * 100)}%`);
    addStat('Temp', (b.nodeTemperatures[idx] ?? 0).toFixed(2));

    const actions = card.createDiv({ cls: 'c3d-card-actions' });
    const openBtn = actions.createEl('button', { cls: 'c3d-btn c3d-btn-primary', text: 'Abrir' });
    this.registerDomEvent(openBtn, 'click', () => {
      const target = node.hostRef ?? node.id;
      void this.app.workspace.openLinkText(target, '', false);
    });

    const enterBtn = actions.createEl('button', { cls: 'c3d-btn', text: 'Entrar' });
    this.registerDomEvent(enterBtn, 'click', () => this.engine?.flyToNode(idx, 12));

    const pathBtn = actions.createEl('button', {
      cls: 'c3d-btn' + (this.waitingPathB && this.pathStartIdx === idx ? ' is-warn' : ''),
      text: this.waitingPathB && this.pathStartIdx === idx ? 'Elige B…' : 'Ruta A→B',
    });
    this.registerDomEvent(pathBtn, 'click', () => {
      this.pathStartIdx = idx;
      this.waitingPathB = true;
      this.renderNodeCard(idx);
      this.showToast('Toca la nota destino B para trazar ruta A→B');
    });

    const pinBtn = actions.createEl('button', {
      cls: 'c3d-btn',
      text: (fl & NodeFlag.PINNED) !== 0 ? 'Soltar' : 'Anclar',
    });
    this.registerDomEvent(pinBtn, 'click', () => this.engine?.togglePinNode(idx));

    const typedBox = card.createDiv({ cls: 'c3d-conn-list' });
    const outgoing = node.typedOutgoing ?? [];
    const incoming = node.typedIncoming ?? [];
    for (const link of outgoing.slice(0, 8)) {
      const row = typedBox.createDiv({ cls: 'c3d-conn-row' });
      row.createSpan({ cls: 'c3d-dir-out', text: '→' });
      row.createSpan({ cls: 'c3d-conn-name', text: `${link.predicate}: ${link.targetLabel}` });
    }
    for (const link of incoming.slice(0, 8)) {
      const row = typedBox.createDiv({ cls: 'c3d-conn-row' });
      row.createSpan({ cls: 'c3d-dir-in', text: '←' });
      row.createSpan({ cls: 'c3d-conn-name', text: `${link.predicate}: ${link.sourceLabel}` });
    }

    const connList = card.createDiv({ cls: 'c3d-conn-list' });
    const conns = getNodeConnections(this.dataset, idx, 16);
    for (let i = 0; i < conns.length; i++) {
      const c = conns[i]!;
      const nb = this.dataset.nodes[c.neighborIndex];
      if (!nb) continue;
      const row = connList.createDiv({ cls: 'c3d-conn-row' });
      const sym = c.direction === 2 ? '←' : c.direction === 1 ? '→' : '⇄';
      const dirCls = c.direction === 2 ? 'c3d-dir-in' : c.direction === 1 ? 'c3d-dir-out' : 'c3d-dir-bi';
      row.createSpan({ cls: dirCls, text: sym });
      row.createSpan({ cls: 'c3d-conn-name', text: nb.label });
      row.createSpan({ cls: 'c3d-conn-w', text: c.weight.toFixed(2) });
      this.registerDomEvent(row, 'click', () => {
        this.engine?.selectNode(c.neighborIndex, true);
        this.engine?.flyToNode(c.neighborIndex, 16);
      });
    }
  }

  private renderClusterChips(): void {
    const box = this.chipsEl;
    if (!box || !this.dataset) return;
    box.empty();
    const isRoi = Boolean(this.engine?.getFilterState().roiMode);

    for (let k = 0; k < this.dataset.clusters.length; k++) {
      const c = this.dataset.clusters[k]!;
      const chip = box.createEl('button', {
        cls:
          'c3d-chip' +
          (c.enabled === false ? ' is-off' : '') +
          (isRoi && c.roiSelected ? ' is-roi' : ''),
      });
      const dot = chip.createSpan({ cls: 'c3d-dot' });
      dot.style.background = c.colorHex;
      chip.createSpan({ text: c.label });
      chip.createSpan({ cls: 'c3d-chip-cnt', text: String(c.memberCount) });
      this.registerDomEvent(chip, 'click', () => {
        if (this.engine?.getFilterState().roiMode) {
          c.roiSelected = !c.roiSelected;
          const diag = this.engine.recomputeFocusMasks();
          this.renderRoiDiagnostic(diag);
        } else {
          c.enabled = c.enabled === false;
        }
        this.renderClusterChips();
      });
    }
  }

  private renderRoiDiagnostic(diag: RoiBridgeDiagnostic | null): void {
    const el = this.roiDiagEl;
    if (!el) return;
    el.removeClass('is-open');
    el.removeClass('is-ok');
    if (!diag) return;
    el.addClass('is-open');
    if (diag.selectedClusterCount < 2) {
      el.textContent = 'Selecciona al menos 2 campos abajo para aislar sus puentes inter-zona.';
      return;
    }
    if (!diag.isStructuralGap) el.addClass('is-ok');
    el.textContent = diag.isStructuralGap
      ? `Brecha estructural: solo ${diag.bridgeEdgeCount} puentes (${diag.bridgeNodeCount} bisagras) conectan estos campos.`
      : `Acoplamiento activo: ${diag.bridgeEdgeCount} tractos inter-zona uniendo ${diag.bridgeNodeCount} nodos bisagra.`;
  }

  private setAuditMetric(key: 'q' | 'rho' | 'r10' | 'hsep', valStr: string, grade: 'good' | 'mid' | 'low'): void {
    const mini = this.auditMiniEls?.[key];
    if (mini) {
      mini.val.textContent = valStr;
      mini.dot.className = `c3d-am-dot is-${grade}`;
    }
    const box = this.auditBoxEls?.[key];
    if (box) {
      box.val.textContent = valStr;
      box.dot.className = `c3d-am-dot is-${grade}`;
    }
  }

  private renderAudit(report: AuditReport): void {
    const grade = (v: number, good: number, mid: number): 'good' | 'mid' | 'low' =>
      v >= good ? 'good' : v >= mid ? 'mid' : 'low';
    this.setAuditMetric('q', report.modularityQ.toFixed(2), grade(report.modularityQ, 0.4, 0.25));
    this.setAuditMetric('rho', report.spearmanRho.toFixed(2), grade(report.spearmanRho, 0.55, 0.35));
    this.setAuditMetric('r10', `${Math.round(report.recallAt10 * 100)}%`, grade(report.recallAt10, 0.5, 0.3));
    this.setAuditMetric('hsep', report.hubSeparation.toFixed(2), grade(report.hubSeparation, 0.18, 0.1));
    if (this.auditMsEl) this.auditMsEl.textContent = `${report.computeMs} ms`;
  }

  private updateSimStatus(state: SimulationState): void {
    if (!this.physDotEl || !this.physLabelEl) return;
    const active = state === 'running' || state === 'cooling';
    this.physDotEl.toggleClass('is-running', active);
    this.physLabelEl.textContent =
      state === 'settled' || state === 'idle'
        ? '0% CPU'
        : state === 'cooling'
          ? 'Enfriando'
          : 'Simulando';
  }

  private toggleSearch(open: boolean): void {
    if (!this.searchOverlayEl || !this.searchInputEl) return;
    this.searchOverlayEl.toggleClass('is-open', open);
    if (open) {
      this.searchInputEl.value = '';
      this.renderSearchResults('');
      setTimeout(() => this.searchInputEl?.focus(), 20);
    }
  }

  private renderSearchResults(query: string): void {
    const box = this.searchResultsEl;
    if (!box || !this.dataset) return;
    box.empty();
    const matches = query.trim()
      ? searchNodes(this.dataset, query, 18)
      : this.dataset.nodes.filter((n) => n.isHub).slice(0, 14);

    if (matches.length === 0) {
      box.createDiv({ cls: 'c3d-search-empty', text: 'Sin coincidencias' });
      return;
    }

    for (let i = 0; i < matches.length; i++) {
      const node = matches[i]!;
      const cl = this.dataset.clusters[node.clusterId];
      const row = box.createDiv({ cls: 'c3d-search-row' });
      row.createSpan({ text: node.label });
      row.createSpan({ cls: 'c3d-search-deg', text: `${cl?.label ?? ''} · ${node.degree}` });
      this.registerDomEvent(row, 'click', () => {
        this.toggleSearch(false);
        this.engine?.selectNode(node.index, true);
        this.engine?.flyToNode(node.index, 16);
      });
    }
  }

  private showToast(msg: string): void {
    if (!this.toastEl) return;
    this.toastEl.textContent = msg;
    this.toastEl.addClass('is-open');
    if (this.toastTimer !== null) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => this.toastEl?.removeClass('is-open'), 2200);
  }

  private buildHud(root: HTMLElement, settings: ConnectomePluginSettings): void {
    // ── Barra superior compacta ──────────────────────────────────────────────
    const topbar = root.createDiv({ cls: 'c3d-topbar' });
    const leftGroup = topbar.createDiv({ cls: 'c3d-hud-group' });
    const statusPill = leftGroup.createDiv({ cls: 'c3d-pill' });
    this.physDotEl = statusPill.createSpan({ cls: 'c3d-phys-dot is-running' });
    statusPill.createSpan({ text: `${PLUGIN_VERSION} · ` });
    this.physLabelEl = statusPill.createSpan({ text: 'Simulando' });
    statusPill.createSpan({ text: ' · ' });
    this.nodeCountEl = statusPill.createSpan({ text: '--n' });
    statusPill.createSpan({ text: ' · ' });
    this.fpsEl = statusPill.createSpan({ cls: 'c3d-fps', text: '--' });
    statusPill.createSpan({ text: ' fps' });

    const rightGroup = topbar.createDiv({ cls: 'c3d-hud-group' });

    const searchBtn = rightGroup.createEl('button', { cls: 'c3d-hud-btn', text: '🔍' });
    searchBtn.setAttribute('aria-label', 'Buscar nota (/ o Ctrl+K)');
    this.registerDomEvent(searchBtn, 'click', () => this.toggleSearch(true));

    this.lensBtnEl = rightGroup.createEl('button', {
      cls: 'c3d-hud-btn',
      text: LENS_NAMES[settings.lensMode],
    });
    this.lensBtnEl.setAttribute('title', 'Cambiar lente analítica');
    this.registerDomEvent(this.lensBtnEl, 'click', () => {
      const cur = this.engine?.getFilterState().lensMode ?? 'topics';
      const next = LENS_ORDER[(LENS_ORDER.indexOf(cur) + 1) % LENS_ORDER.length]!;
      this.setLens(next, true);
    });

    const curSphereInfo = SPHERE_STYLES[settings.sphereStyle] ?? SPHERE_STYLES[0]!;
    this.sphereBtnEl = rightGroup.createEl('button', { cls: 'c3d-hud-btn' });
    this.sphereBtnEl.setAttribute('title', 'Cambiar estilo de esfera');
    this.sphereDotEl = this.sphereBtnEl.createSpan({ cls: 'c3d-sphere-dot' });
    this.sphereDotEl.style.background = curSphereInfo.iconBg;
    this.sphereDotEl.style.border = curSphereInfo.id === 3 ? '1.5px solid #38bdf8' : 'none';
    this.sphereBtnEl.createSpan({ cls: 'c3d-sphere-label', text: curSphereInfo.short });
    this.registerDomEvent(this.sphereBtnEl, 'click', () => {
      const cur = this.engine?.getThemeConfig().sphereStyle ?? 0;
      const next = ((cur + 1) % SPHERE_STYLES.length) as SphereStyle;
      this.setSphereStyle(next, true);
    });

    const resetBtn = rightGroup.createEl('button', { cls: 'c3d-hud-btn c3d-icon-only', text: '↺' });
    resetBtn.setAttribute('aria-label', 'Vista global');
    this.registerDomEvent(resetBtn, 'click', () => this.engine?.resetCamera());

    this.gearBtnEl = rightGroup.createEl('button', { cls: 'c3d-hud-btn' });
    this.gearBtnEl.createSpan({ text: '⚙' });
    this.gearBtnEl.createSpan({ cls: 'c3d-hide-xs', text: ' Controles' });
    this.gearBtnEl.setAttribute('aria-label', 'Abrir controles');
    this.registerDomEvent(this.gearBtnEl, 'click', () => this.toggleDrawer());

    // ── Barras secundarias: Migas de pan + Pathfinder A→B ────────────────────
    const subBars = root.createDiv({ cls: 'c3d-sub-bars' });
    this.trailBarEl = subBars.createDiv({ cls: 'c3d-crumb-bar' });
    this.pathBarEl = subBars.createDiv({ cls: 'c3d-crumb-bar c3d-path-bar' });

    // ── Barra inferior izquierda: Mini Auditoría + Leyenda cromática ─────────
    const bottomLeft = root.createDiv({ cls: 'c3d-bottom-left' });
    const auditMiniBtn = bottomLeft.createEl('button', { cls: 'c3d-audit-mini' });
    auditMiniBtn.setAttribute('title', 'Abrir pestaña Motor y Auditoría');
    const mkMiniItem = (label: string): { val: HTMLElement; dot: HTMLElement } => {
      const item = auditMiniBtn.createSpan({ cls: 'c3d-am-item' });
      const dot = item.createSpan({ cls: 'c3d-am-dot' });
      item.createSpan({ text: `${label} ` });
      const val = item.createEl('strong', { text: '--' });
      return { val, dot };
    };
    this.auditMiniEls = {
      q: mkMiniItem('Q'),
      rho: mkMiniItem('ρ'),
      r10: mkMiniItem('R@10'),
      hsep: mkMiniItem('H'),
    };
    this.registerDomEvent(auditMiniBtn, 'click', () => {
      this.toggleDrawer(true);
      this.selectTab('motor');
    });

    this.legendBarEl = bottomLeft.createDiv({ cls: 'c3d-legend-bar' });

    // ── Tarjeta flotante de neurona seleccionada ─────────────────────────────
    this.nodeCardEl = root.createDiv({ cls: 'c3d-node-card' });

    // ── Panel de controles de 4 pestañas (colapsado al iniciar) ──────────────
    const drawer = root.createDiv({ cls: 'c3d-drawer is-collapsed' });
    this.drawerEl = drawer;
    // Evita que Obsidian Mobile capture gestos horizontales sobre el panel
    this.registerDomEvent(drawer, 'touchstart', (ev) => ev.stopPropagation(), { passive: true });
    this.registerDomEvent(drawer, 'touchmove', (ev) => ev.stopPropagation(), { passive: true });

    const handle = drawer.createDiv({ cls: 'c3d-sheet-handle' });
    handle.createDiv({ cls: 'c3d-sheet-handle-bar' });
    this.registerDomEvent(handle, 'click', () => this.toggleDrawer(false));

    const tabNav = drawer.createDiv({ cls: 'c3d-panel-tabs' });
    const tabs: ReadonlyArray<{ id: DrawerTabId; label: string }> = [
      { id: 'lentes', label: 'Lentes' },
      { id: 'motor', label: 'Motor' },
      { id: 'esferas', label: 'Esferas' },
      { id: 'red', label: 'Red' },
    ];
    for (const t of tabs) {
      const btn = tabNav.createEl('button', {
        cls: 'c3d-tab-btn' + (t.id === 'lentes' ? ' is-active' : ''),
        text: t.label,
      });
      this.tabButtons.set(t.id, btn);
      this.registerDomEvent(btn, 'click', () => this.selectTab(t.id));
    }

    const body = drawer.createDiv({ cls: 'c3d-panel-body' });

    const addSlider = (
      parent: HTMLElement,
      label: string,
      min: number,
      max: number,
      step: number,
      value: number,
      fmt: (v: number) => string,
      onChange: (v: number) => void,
      coalesceOpts?: ValueCoalescerOptions,
    ): void => {
      const row = parent.createDiv({ cls: 'c3d-slider-row' });
      const head = row.createDiv({ cls: 'c3d-slider-head' });
      head.createSpan({ cls: 'c3d-slider-label', text: label });
      const valEl = head.createSpan({ cls: 'c3d-mono', text: fmt(value) });
      const wrap = row.createDiv({ cls: 'c3d-slider-wrap' });
      const input = wrap.createEl('input', { cls: 'c3d-range', type: 'range' });
      input.min = String(min);
      input.max = String(max);
      input.step = String(step);
      input.value = String(value);

      let lastEmitted = value;
      const stepDecimals = (String(step).split('.')[1] ?? '').length;
      const coalescer = createValueCoalescer<number>(onChange, coalesceOpts);

      const applyValue = (rawVal: number): void => {
        const clamped = Math.max(min, Math.min(max, rawVal));
        const snapped = Number((Math.round((clamped - min) / step) * step + min).toFixed(stepDecimals));
        const finalVal = Math.max(min, Math.min(max, snapped));
        input.value = String(finalVal);
        valEl.textContent = fmt(finalVal);
        if (Math.abs(finalVal - lastEmitted) > 1e-6) {
          lastEmitted = finalVal;
          coalescer.schedule(finalVal);
        }
      };

      const scrubFromClientX = (clientX: number): void => {
        const rect = input.getBoundingClientRect();
        if (rect.width <= 1) return;
        const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
        applyValue(min + ratio * (max - min));
      };

      this.registerDomEvent(input, 'input', () => {
        applyValue(parseFloat(input.value));
      });
      this.registerDomEvent(input, 'change', () => {
        applyValue(parseFloat(input.value));
        coalescer.flush();
      });

      // Control táctil directo para iOS WKWebView: bloquea el arrastre del panel y permite deslizar el slider suavemente
      let touchDragging = false;
      this.registerDomEvent(
        wrap,
        'touchstart',
        (ev: TouchEvent) => {
          const t = ev.touches[0];
          if (!t) return;
          touchDragging = true;
          ev.stopPropagation();
          ev.preventDefault();
          scrubFromClientX(t.clientX);
        },
        { passive: false },
      );
      this.registerDomEvent(
        wrap,
        'touchmove',
        (ev: TouchEvent) => {
          if (!touchDragging) return;
          const t = ev.touches[0];
          if (!t) return;
          ev.stopPropagation();
          ev.preventDefault();
          scrubFromClientX(t.clientX);
        },
        { passive: false },
      );
      this.registerDomEvent(
        wrap,
        'touchend',
        (ev: TouchEvent) => {
          if (!touchDragging) return;
          touchDragging = false;
          coalescer.flush();
          ev.stopPropagation();
        },
        { passive: true },
      );
      this.registerDomEvent(
        wrap,
        'touchcancel',
        () => {
          touchDragging = false;
          coalescer.flush();
        },
        { passive: true },
      );
    };

    const addToggle = (
      parent: HTMLElement,
      label: string,
      initial: boolean,
      fullWidth: boolean,
      onClick: (btn: HTMLButtonElement) => void,
    ): HTMLButtonElement => {
      const btn = parent.createEl('button', {
        cls: 'c3d-toggle-btn' + (initial ? ' is-active' : '') + (fullWidth ? ' is-full' : ''),
      });
      btn.createSpan({ cls: 'c3d-toggle-label', text: label });
      btn.createSpan({ cls: 'c3d-ind' });
      this.registerDomEvent(btn, 'click', () => onClick(btn));
      return btn;
    };

    // ─── PESTAÑA 1: LENTES, FOCO, ROI Y CAMPOS LEIDEN ────────────────────────
    const paneLentes = body.createDiv({ cls: 'c3d-tab-pane is-active' });
    this.tabPanes.set('lentes', paneLentes);

    const blkLens = paneLentes.createDiv({ cls: 'c3d-section' });
    blkLens.createDiv({ cls: 'c3d-sec-title', text: 'Lente analítica (GPU)' });
    const lensGrid = blkLens.createDiv({ cls: 'c3d-seg-5' });
    for (const mode of LENS_ORDER) {
      const b = lensGrid.createEl('button', {
        cls: 'c3d-seg-btn' + (settings.lensMode === mode ? ' is-active' : ''),
        text: LENS_NAMES[mode],
      });
      this.lensSegButtons.set(mode, b);
      this.registerDomEvent(b, 'click', () => this.setLens(mode));
    }

    const blkFocus = paneLentes.createDiv({ cls: 'c3d-section' });
    blkFocus.createDiv({ cls: 'c3d-sec-title', text: 'Modo de foco y filtros estructurales' });
    const focusGrid = blkFocus.createDiv({ cls: 'c3d-seg-3 c3d-mb-sm' });
    const focusDefs: ReadonlyArray<{ id: FocusMode; label: string }> = [
      { id: 'global', label: 'Global' },
      { id: 'neighborhood', label: 'Vecindario' },
      { id: 'sphere', label: 'Esfera 3D' },
    ];
    for (const f of focusDefs) {
      const b = focusGrid.createEl('button', {
        cls: 'c3d-seg-btn' + (settings.focusMode === f.id ? ' is-active' : ''),
        text: f.label,
      });
      this.focusSegButtons.set(f.id, b);
      this.registerDomEvent(b, 'click', () => this.setFocusMode(f.id));
    }

    const focusToggles = blkFocus.createDiv({ cls: 'c3d-toggle-grid' });
    addToggle(focusToggles, `Saltos: ${settings.focusHops}`, settings.focusHops === 2, false, (btn) => {
      const next: 1 | 2 = this.engine?.getFilterState().focusHops === 1 ? 2 : 1;
      this.engine?.updateFilters({ focusHops: next });
      btn.toggleClass('is-active', next === 2);
      const lbl = btn.querySelector('.c3d-toggle-label');
      if (lbl) lbl.textContent = `Saltos: ${next}`;
      this.queueSaveSettings({ focusHops: next });
    });

    this.tglRadarEl = addToggle(focusToggles, 'Radar [[?]]', false, false, (btn) => {
      const next = !this.engine?.getFilterState().radarMode;
      this.engine?.updateFilters({
        radarMode: next,
        roiMode: next ? false : this.engine.getFilterState().roiMode,
      });
      btn.toggleClass('is-active', next);
      if (next) {
        this.tglRoiEl?.removeClass('is-active');
        this.renderRoiDiagnostic(null);
      }
      this.renderClusterChips();
    });

    this.tglRoiEl = addToggle(focusToggles, 'Filtro ROI de puentes (2+ campos)', false, true, (btn) => {
      const next = !this.engine?.getFilterState().roiMode;
      const diag = this.engine?.updateFilters({
        roiMode: next,
        radarMode: next ? false : this.engine.getFilterState().radarMode,
      }) ?? null;
      btn.toggleClass('is-active', next);
      if (next) this.tglRadarEl?.removeClass('is-active');
      this.renderRoiDiagnostic(diag);
      this.renderClusterChips();
    });

    addToggle(focusToggles, 'Sincronizar con nota activa', settings.syncActiveNote, true, (btn) => {
      const next = !this.host.getSettings().syncActiveNote;
      btn.toggleClass('is-active', next);
      this.queueSaveSettings({ syncActiveNote: next });
      this.showToast(next ? 'Sincronización con nota activa: ON' : 'Sincronización con nota activa: OFF');
    });

    addToggle(focusToggles, 'Ocultar 90_Fuentes/ (solo destilado)', settings.hideSources, true, (btn) => {
      const next = !this.host.getSettings().hideSources;
      btn.toggleClass('is-active', next);
      this.queueSaveSettings({ hideSources: next });
      const ds = buildVaultGraphDataset(this.app, { hideSources: next });
      this.dataset = ds;
      this.clearPath();
      this.selectedIdx = null;
      this.nodeCardEl?.removeClass('is-open');
      this.engine?.setDataset(ds);
      this.renderClusterChips();
      this.renderBreadcrumbs();
      this.updateLegendBar();
      this.showToast(next ? `Solo conocimiento destilado (${ds.nodes.length}n)` : `Bóveda completa con fuentes (${ds.nodes.length}n)`);
    });

    const blkClass = paneLentes.createDiv({ cls: 'c3d-section' });
    blkClass.createDiv({ cls: 'c3d-sec-title', text: 'Filtro por clase ontológica' });
    const classGrid = blkClass.createDiv({ cls: 'c3d-toggle-grid' });
    const activeClasses = new Set<string>(ONTOLOGY_CLASSES);
    for (const cls of ONTOLOGY_CLASSES) {
      addToggle(classGrid, cls, true, false, (btn) => {
        if (activeClasses.has(cls)) activeClasses.delete(cls);
        else activeClasses.add(cls);
        btn.toggleClass('is-active', activeClasses.has(cls));
        const enabled = activeClasses.size === ONTOLOGY_CLASSES.length ? null : Array.from(activeClasses);
        this.engine?.updateFilters({ enabledClasses: enabled });
      });
    }

    const blkPred = paneLentes.createDiv({ cls: 'c3d-section' });
    blkPred.createDiv({ cls: 'c3d-sec-title', text: 'Filtro por predicado tipado' });
    const predGrid = blkPred.createDiv({ cls: 'c3d-toggle-grid' });
    const activePreds = new Set<string>(TYPED_PREDICATES);
    for (const pred of TYPED_PREDICATES) {
      addToggle(predGrid, pred, true, false, (btn) => {
        if (activePreds.has(pred)) activePreds.delete(pred);
        else activePreds.add(pred);
        btn.toggleClass('is-active', activePreds.has(pred));
        const enabled = activePreds.size === TYPED_PREDICATES.length ? null : Array.from(activePreds);
        this.engine?.updateFilters({ enabledPredicates: enabled });
      });
    }

    this.roiDiagEl = blkFocus.createDiv({ cls: 'c3d-diag-box' });

    const blkClusters = paneLentes.createDiv({ cls: 'c3d-section' });
    const clHead = blkClusters.createDiv({ cls: 'c3d-sec-title' });
    clHead.createSpan({ text: 'Comunidades Leiden (OKLCH)' });
    const showAllBtn = clHead.createEl('button', { cls: 'c3d-link-btn', text: 'Mostrar todos' });
    this.registerDomEvent(showAllBtn, 'click', () => {
      if (!this.dataset) return;
      for (const c of this.dataset.clusters) {
        c.enabled = true;
        c.roiSelected = false;
      }
      this.renderClusterChips();
      this.renderRoiDiagnostic(this.engine?.recomputeFocusMasks() ?? null);
    });
    this.chipsEl = blkClusters.createDiv({ cls: 'c3d-chips' });

    // ─── PESTAÑA 2: MOTOR TOPOLÓGICO v5 Y AUDITORÍA ──────────────────────────
    const paneMotor = body.createDiv({ cls: 'c3d-tab-pane' });
    this.tabPanes.set('motor', paneMotor);

    const blkSimActions = paneMotor.createDiv({ cls: 'c3d-section' });
    blkSimActions.createDiv({ cls: 'c3d-sec-title', text: 'Control de simulación' });
    const actGrid1 = blkSimActions.createDiv({ cls: 'c3d-seg-2 c3d-mb-sm' });
    const chaosBtn = actGrid1.createEl('button', { cls: 'c3d-btn', text: 'Re-simular caos' });
    this.registerDomEvent(chaosBtn, 'click', () => {
      this.driver?.resetToChaos?.();
      this.showToast('Re-simulando topología desde caos inicial');
    });
    const reloadBtn = actGrid1.createEl('button', { cls: 'c3d-btn c3d-btn-primary', text: 'Recargar bóveda' });
    this.registerDomEvent(reloadBtn, 'click', () => {
      const ds = buildVaultGraphDataset(this.app, { hideSources: this.host.getSettings().hideSources });
      this.dataset = ds;
      this.clearPath();
      this.selectedIdx = null;
      this.nodeCardEl?.removeClass('is-open');
      this.engine?.setDataset(ds);
      this.renderClusterChips();
      this.renderBreadcrumbs();
      this.updateLegendBar();
      this.showToast(`Bóveda recargada: ${ds.nodes.length} notas`);
    });

    const actGrid2 = blkSimActions.createDiv({ cls: 'c3d-seg-2' });
    const relaxBtn = actGrid2.createEl('button', { cls: 'c3d-btn', text: 'Relajar +' });
    this.registerDomEvent(relaxBtn, 'click', () => this.driver?.reheat(0.55));
    const auditBtn = actGrid2.createEl('button', { cls: 'c3d-btn', text: 'Auditar ahora' });
    this.registerDomEvent(auditBtn, 'click', () => {
      this.driver?.runAudit?.();
      this.showToast('Auditoría topológica ejecutada');
    });

    const blkParams = paneMotor.createDiv({ cls: 'c3d-section' });
    blkParams.createDiv({ cls: 'c3d-sec-title', text: 'Parámetros LinLog + Barnes-Hut 3D' });
    addSlider(blkParams, 'Atracción LinLog (k_a)', 0.2, 2.5, 0.01, settings.ka, (v) => v.toFixed(2), (ka) => {
      this.driver?.updateConfig?.({ ka });
      this.queueSaveSettings({ ka });
    }, { minIntervalMs: 32 });
    addSlider(blkParams, 'Repulsión Barnes-Hut (k_r)', 4.0, 60.0, 0.5, settings.kr, (v) => v.toFixed(1), (kr) => {
      this.driver?.updateConfig?.({ kr });
      this.queueSaveSettings({ kr });
    }, { minIntervalMs: 32 });
    addSlider(blkParams, 'Resolución Leiden (γ₁)', 0.35, 1.6, 0.01, settings.gamma1, (v) => v.toFixed(2), (gamma1) => {
      this.driver?.updateConfig?.({ gamma1 });
      this.queueSaveSettings({ gamma1 });
    }, { debounceMs: 180 });
    addSlider(blkParams, 'Precisión Octree (θ)', 0.45, 1.35, 0.01, settings.thetaCold, (v) => v.toFixed(2), (thetaCold) => {
      this.driver?.updateConfig?.({ thetaCold });
      this.queueSaveSettings({ thetaCold });
    }, { minIntervalMs: 32 });
    addSlider(blkParams, 'Sesgo de campo (k_tax)', 0.0, 0.12, 0.001, settings.ktax, (v) => v.toFixed(3), (ktax) => {
      this.driver?.updateConfig?.({ ktax });
      this.queueSaveSettings({ ktax });
    }, { minIntervalMs: 32 });
    addSlider(blkParams, 'Radio grupos pequeños', 0.25, 1.20, 0.01, settings.smallClusterRadialScale ?? 0.58, (v) => v.toFixed(2), (smallClusterRadialScale) => {
      this.driver?.updateConfig?.({ smallClusterRadialScale });
      this.queueSaveSettings({ smallClusterRadialScale });
    }, { minIntervalMs: 32 });
    addSlider(blkParams, 'Cohesión grupos pequeños', 0.50, 2.60, 0.01, settings.smallClusterCohesion ?? 1.55, (v) => v.toFixed(2), (smallClusterCohesion) => {
      this.driver?.updateConfig?.({ smallClusterCohesion });
      this.queueSaveSettings({ smallClusterCohesion });
    }, { minIntervalMs: 32 });

    const blkAudit = paneMotor.createDiv({ cls: 'c3d-section' });
    const audHead = blkAudit.createDiv({ cls: 'c3d-sec-title' });
    audHead.createSpan({ text: 'Auditoría Topológica' });
    this.auditMsEl = audHead.createSpan({ cls: 'c3d-mono', text: '-- ms' });
    const audGrid = blkAudit.createDiv({ cls: 'c3d-audit-grid' });
    const mkAuditBox = (title: string, desc: string): { val: HTMLElement; dot: HTMLElement } => {
      const box = audGrid.createDiv({ cls: 'c3d-audit-box' });
      const top = box.createDiv({ cls: 'c3d-ab-top' });
      top.createSpan({ text: title });
      const dot = top.createSpan({ cls: 'c3d-am-dot' });
      const val = box.createDiv({ cls: 'c3d-ab-val', text: '--' });
      box.createDiv({ cls: 'c3d-ab-desc', text: desc });
      return { val, dot };
    };
    this.auditBoxEls = {
      q: mkAuditBox('Modularidad Q', 'Obj. ≥ 0.40 · Comunidades L1'),
      rho: mkAuditBox('Spearman ρ', 'Obj. ≥ 0.55 · Fidelidad global'),
      r10: mkAuditBox('Recall@10', 'Obj. ≥ 0.50 · Vecindario 3D'),
      hsep: mkAuditBox('Sep. Hubs H', 'Obj. ≥ 0.18 · Anti-hairball'),
    };

    // ─── PESTAÑA 3: ESFERAS Y ETIQUETAS ──────────────────────────────────────
    const paneEsferas = body.createDiv({ cls: 'c3d-tab-pane' });
    this.tabPanes.set('esferas', paneEsferas);

    const blkSphStyle = paneEsferas.createDiv({ cls: 'c3d-section' });
    blkSphStyle.createDiv({ cls: 'c3d-sec-title', text: 'Estilo de esfera (GPU)' });
    const sphGrid = blkSphStyle.createDiv({ cls: 'c3d-seg-5 c3d-mb-sm' });
    for (const s of SPHERE_STYLES) {
      const b = sphGrid.createEl('button', {
        cls: 'c3d-seg-btn' + (settings.sphereStyle === s.id ? ' is-active' : ''),
        text: s.short,
      });
      this.sphereSegButtons.set(s.id, b);
      this.registerDomEvent(b, 'click', () => this.setSphereStyle(s.id));
    }

    const matcapRow = blkSphStyle.createDiv({ cls: 'c3d-matcap-row' });
    this.matcapCanvasEl = matcapRow.createEl('canvas', { cls: 'c3d-matcap-preview' });
    this.matcapCanvasEl.width = 64;
    this.matcapCanvasEl.height = 64;
    const matcapMeta = matcapRow.createDiv({ cls: 'c3d-matcap-meta' });
    matcapMeta.createEl('strong', { text: 'Atlas MatCap 2×2 (256px)' });
    matcapMeta.createEl('br');
    matcapMeta.createSpan({ text: 'Hubs oscuros, somas, puentes y anillos [[?]].' });

    const blkSphSize = paneEsferas.createDiv({ cls: 'c3d-section' });
    blkSphSize.createDiv({ cls: 'c3d-sec-title', text: 'Tamaño y etiquetas' });
    addSlider(blkSphSize, 'Tamaño global', 0.35, 2.2, 0.05, settings.nodeSizeScale, (v) => `${v.toFixed(2)}×`, (nodeSizeScale) => {
      this.engine?.updateTheme({ nodeSizeScale });
      this.queueSaveSettings({ nodeSizeScale });
    });
    addSlider(blkSphSize, 'Escala de hubs', 0.5, 1.8, 0.05, settings.hubScale, (v) => `${v.toFixed(2)}×`, (hubScale) => {
      this.engine?.updateTheme({ hubScale });
      this.queueSaveSettings({ hubScale });
    });

    const sphToggles = blkSphSize.createDiv({ cls: 'c3d-toggle-grid c3d-mt-sm' });
    addToggle(sphToggles, 'Etiquetas', settings.showLabels, false, (btn) => {
      const next = !this.engine?.getFilterState().showLabels;
      this.engine?.updateFilters({ showLabels: next });
      btn.toggleClass('is-active', next);
      this.queueSaveSettings({ showLabels: next });
    });
    addToggle(sphToggles, 'Debug LOD', settings.lodDebug, false, (btn) => {
      const next = !this.engine?.getThemeConfig().lodDebug;
      this.engine?.updateTheme({ lodDebug: next });
      btn.toggleClass('is-active', next);
      this.queueSaveSettings({ lodDebug: next });
    });

    // ─── PESTAÑA 4: RED, CALIBRACIÓN LUMÍNICA Y FIBRAS HEB ───────────────────
    const paneRed = body.createDiv({ cls: 'c3d-tab-pane' });
    this.tabPanes.set('red', paneRed);

    const blkLight = paneRed.createDiv({ cls: 'c3d-section' });
    blkLight.createDiv({ cls: 'c3d-sec-title', text: 'Calibración lumínica (sin quemado)' });
    addSlider(blkLight, 'Brillo en reposo', 0.15, 1.0, 0.01, settings.restBrightness, (v) => v.toFixed(2), (restBrightness) => {
      this.engine?.updateTheme({ restBrightness });
      this.queueSaveSettings({ restBrightness });
    });
    addSlider(blkLight, 'Intensidad de color', 0.8, 1.8, 0.05, settings.colorSaturation, (v) => `${v.toFixed(2)}×`, (colorSaturation) => {
      this.engine?.updateTheme({ colorSaturation });
      this.queueSaveSettings({ colorSaturation });
    });
    addSlider(blkLight, 'Opacidad de red', 0.3, 1.0, 0.02, settings.opacity, (v) => v.toFixed(2), (opacity) => {
      this.engine?.updateTheme({ opacity });
      this.queueSaveSettings({ opacity });
    });

    const blendGrid = blkLight.createDiv({ cls: 'c3d-seg-2 c3d-mt-sm' });
    const btnChrom = blendGrid.createEl('button', {
      cls: 'c3d-seg-btn' + (!settings.useAdditiveBlending ? ' is-active' : ''),
      text: 'Cromática',
    });
    const btnAdd = blendGrid.createEl('button', {
      cls: 'c3d-seg-btn' + (settings.useAdditiveBlending ? ' is-active' : ''),
      text: 'Aditiva',
    });
    this.blendSegButtons.set('chromatic', btnChrom);
    this.blendSegButtons.set('additive', btnAdd);
    this.registerDomEvent(btnChrom, 'click', () => this.setBlendMode(false));
    this.registerDomEvent(btnAdd, 'click', () => this.setBlendMode(true));

    const blkTheme = paneRed.createDiv({ cls: 'c3d-section' });
    blkTheme.createDiv({ cls: 'c3d-sec-title', text: 'Tema visual y Galaxia Estelar' });
    const themeGrid = blkTheme.createDiv({ cls: 'c3d-seg-2 c3d-mt-sm' });
    const themeButtons = new Map<VisualThemeId, HTMLButtonElement>();
    const themeDefs: Array<{ id: VisualThemeId; label: string }> = [
      { id: 'obsidian', label: 'Obsidiana' },
      { id: 'cosmic', label: 'Cósmica' },
      { id: 'metallic', label: 'Metálica' },
      { id: 'blackhole', label: 'Agujeros' },
    ];
    for (const def of themeDefs) {
      const btn = themeGrid.createEl('button', {
        cls: 'c3d-seg-btn' + ((settings.visualTheme ?? 'obsidian') === def.id ? ' is-active' : ''),
        text: def.label,
      });
      themeButtons.set(def.id, btn);
      this.registerDomEvent(btn, 'click', () => {
        themeButtons.forEach((b, id) => b.toggleClass('is-active', id === def.id));
        const currentPalette = this.engine?.getThemeConfig().colorPalette ?? settings.colorPalette ?? 'cosmic';
        const keepExplicit = currentPalette === 'holo-neuronal' || currentPalette === 'sinapsis-bio';
        const colorPalette: ColorPaletteMode = keepExplicit
          ? currentPalette
          : def.id === 'metallic'
            ? 'metallic'
            : def.id === 'obsidian'
              ? 'oklch'
              : 'cosmic';
        this.engine?.updateTheme({ visualTheme: def.id, colorPalette });
        this.queueSaveSettings({ visualTheme: def.id, colorPalette });
      });
    }
    const paletteGrid = blkTheme.createDiv({ cls: 'c3d-seg-4 c3d-mt-sm' });
    const paletteButtons = new Map<ColorPaletteMode, HTMLButtonElement>();
    const paletteDefs: Array<{ id: ColorPaletteMode; label: string }> = [
      { id: 'cosmic', label: 'Cósmica' },
      { id: 'oklch', label: 'OKLCH' },
      { id: 'holo-neuronal', label: 'Holo Neuronal' },
      { id: 'sinapsis-bio', label: 'Sinapsis Bio' },
    ];
    const activePalette = settings.colorPalette ?? 'cosmic';
    for (const def of paletteDefs) {
      const btn = paletteGrid.createEl('button', {
        cls: 'c3d-seg-btn' + (activePalette === def.id ? ' is-active' : ''),
        text: def.label,
      });
      paletteButtons.set(def.id, btn);
      this.registerDomEvent(btn, 'click', () => {
        paletteButtons.forEach((b, id) => b.toggleClass('is-active', id === def.id));
        this.engine?.updateTheme({ colorPalette: def.id });
        this.queueSaveSettings({ colorPalette: def.id });
      });
    }
    const galaxyBtn = blkTheme.createEl('button', {
      cls: 'c3d-seg-btn c3d-mt-sm' + (settings.galaxiaEstelar ? ' is-active' : ''),
      text: 'Galaxia Estelar',
    });
    this.registerDomEvent(galaxyBtn, 'click', () => {
      const next = !(this.engine?.getThemeConfig().galaxiaEstelar ?? false);
      galaxyBtn.toggleClass('is-active', next);
      this.engine?.updateTheme({ galaxiaEstelar: next });
      this.queueSaveSettings({ galaxiaEstelar: next });
    });

    const blkFibers = paneRed.createDiv({ cls: 'c3d-section' });
    blkFibers.createDiv({ cls: 'c3d-sec-title', text: 'Fibras HEB, Niebla y Presupuesto' });
    addSlider(blkFibers, 'Curvatura HEB', 0.0, 2.6, 0.01, settings.edgeCurvature, (v) => v.toFixed(2), (edgeCurvature) => {
      this.engine?.updateTheme({ edgeCurvature });
      this.queueSaveSettings({ edgeCurvature });
    });
    addSlider(blkFibers, 'Tractografía (bundling)', 0.0, 1.6, 0.01, settings.edgeBundling ?? 0.90, (v) => v.toFixed(2), (edgeBundling) => {
      this.engine?.updateTheme({ edgeBundling });
      this.queueSaveSettings({ edgeBundling });
    });
    addSlider(blkFibers, 'Órbitas de hojas', 0.0, 1.0, 0.01, settings.leafOrbit ?? 0.00, (v) => v.toFixed(2), (leafOrbit) => {
      this.engine?.updateTheme({ leafOrbit });
      this.queueSaveSettings({ leafOrbit });
    });
    addSlider(blkFibers, 'Aligerado Macro', 0.0, 1.0, 0.01, settings.edgeThinning ?? 1.00, (v) => v.toFixed(2), (edgeThinning) => {
      this.engine?.updateTheme({ edgeThinning });
      this.queueSaveSettings({ edgeThinning });
    });
    addSlider(blkFibers, 'Jerarquía de hubs', 0.0, 1.0, 0.01, settings.hubHierarchy ?? 0.60, (v) => v.toFixed(2), (hubHierarchy) => {
      this.engine?.updateTheme({ hubHierarchy });
      this.queueSaveSettings({ hubHierarchy });
    });
    addSlider(blkFibers, 'Pulsos sinápticos', 0.0, 1.0, 0.01, settings.synapticPulse ?? 0.45, (v) => v.toFixed(2), (synapticPulse) => {
      this.engine?.updateTheme({ synapticPulse });
      this.queueSaveSettings({ synapticPulse });
    });
    addSlider(blkFibers, 'Anillos holográficos', 0.0, 1.0, 0.01, settings.holoRings ?? 0.50, (v) => v.toFixed(2), (holoRings) => {
      this.engine?.updateTheme({ holoRings });
      this.queueSaveSettings({ holoRings });
    });
    addSlider(blkFibers, 'Profundidad atmosférica', 0.0, 1.0, 0.01, settings.depthAttenuation ?? 0.45, (v) => v.toFixed(2), (depthAttenuation) => {
      this.engine?.updateTheme({ depthAttenuation });
      this.queueSaveSettings({ depthAttenuation });
    });
    addSlider(blkFibers, 'Bloom selectivo', 0.0, 1.0, 0.01, settings.bloom ?? 0.40, (v) => v.toFixed(2), (bloom) => {
      this.engine?.updateTheme({ bloom });
      this.queueSaveSettings({ bloom });
    });
    addSlider(blkFibers, 'Vacío vivo', 0.0, 1.0, 0.01, settings.ambientVoid ?? 0.38, (v) => v.toFixed(2), (ambientVoid) => {
      this.engine?.updateTheme({ ambientVoid });
      this.queueSaveSettings({ ambientVoid });
    });
    const agxBtn = blkFibers.createEl('button', {
      cls: 'c3d-seg-btn c3d-mt-sm' + ((settings.toneMapper ?? 'peak') === 'agx' ? ' is-active' : ''),
      text: 'AgX Punchy',
    });
    this.registerDomEvent(agxBtn, 'click', () => {
      const next = (this.engine?.getThemeConfig().toneMapper ?? 'peak') === 'agx' ? 'peak' : 'agx';
      agxBtn.toggleClass('is-active', next === 'agx');
      this.engine?.updateTheme({ toneMapper: next });
      this.queueSaveSettings({ toneMapper: next });
    });
    addSlider(blkFibers, 'Niebla de profundidad 3D', 0.0, 0.9, 0.01, settings.fogDensity, (v) => v.toFixed(2), (fogDensity) => {
      this.engine?.updateTheme({ fogDensity });
      this.queueSaveSettings({ fogDensity });
    });
    addSlider(blkFibers, 'Presupuesto de fibras', 20, 100, 1, Math.round(settings.edgeBudget * 100), (v) => `${Math.round(v)}%`, (pct) => {
      const edgeBudget = pct / 100;
      this.engine?.updateFilters({ edgeBudget });
      this.queueSaveSettings({ edgeBudget });
    });
    addSlider(blkFibers, 'Umbral fuerza w_ij', 0.0, 0.9, 0.01, settings.minEdgeWeight, (v) => v.toFixed(2), (minEdgeWeight) => {
      this.engine?.updateFilters({ minEdgeWeight });
      this.queueSaveSettings({ minEdgeWeight });
    });

    const netToggles = blkFibers.createDiv({ cls: 'c3d-toggle-grid c3d-mt-sm' });
    addToggle(netToggles, 'Respiración', settings.breathingEnabled, false, (btn) => {
      const next = (this.engine?.getThemeConfig().breathingAmplitude ?? 0) <= 0;
      this.engine?.updateTheme({ breathingAmplitude: next ? 0.24 : 0 });
      btn.toggleClass('is-active', next);
      this.queueSaveSettings({ breathingEnabled: next });
    });
    addToggle(netToggles, 'Pulsos', settings.showSynapticPulses, false, (btn) => {
      const next = !this.engine?.getFilterState().showSynapticPulses;
      this.engine?.updateFilters({ showSynapticPulses: next });
      btn.toggleClass('is-active', next);
      this.queueSaveSettings({ showSynapticPulses: next });
    });

    // ── Modal buscador acotado al ItemView ───────────────────────────────────
    const searchOverlay = root.createDiv({ cls: 'c3d-search-overlay' });
    this.searchOverlayEl = searchOverlay;
    this.registerDomEvent(searchOverlay, 'click', (ev) => {
      if (ev.target === searchOverlay) this.toggleSearch(false);
    });
    const searchBox = searchOverlay.createDiv({ cls: 'c3d-search-box' });
    const searchInput = searchBox.createEl('input', {
      cls: 'c3d-search-input',
      type: 'text',
      placeholder: 'Buscar nota, tag o dominio… (Enter para volar)',
    });
    this.searchInputEl = searchInput;
    this.searchResultsEl = searchBox.createDiv({ cls: 'c3d-search-results' });
    this.registerDomEvent(searchInput, 'input', () => this.renderSearchResults(searchInput.value));
    this.registerDomEvent(searchInput, 'keydown', (ev) => {
      if (ev.key === 'Escape') this.toggleSearch(false);
      if (ev.key === 'Enter' && this.dataset) {
        const first = searchNodes(this.dataset, searchInput.value, 1)[0];
        if (first) {
          this.toggleSearch(false);
          this.engine?.selectNode(first.index, true);
          this.engine?.flyToNode(first.index, 16);
        }
      }
    });

    this.toastEl = root.createDiv({ cls: 'c3d-toast' });
  }
}

function createInlineBlobWorker(): Worker {
  const blob = new Blob([INLINE_WORKER_CODE], { type: 'application/javascript' });
  const url = URL.createObjectURL(blob);
  const worker = new Worker(url);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return worker;
}
