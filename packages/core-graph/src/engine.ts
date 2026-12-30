import { InternalOrbitController } from './interaction/camera';
import {
  computeSafeFrame,
  DEFAULT_SAFE_FRAME_MARGINS,
  type SafeFrameMargins,
  type SafeFrameResult,
} from './interaction/framing';
import {
  BreadcrumbTrail,
  computeFocusAndLensMasks,
} from './interaction/lenses';
import { ensureDatasetCsr, findShortestPathCSR } from './interaction/pathfinder';
import { pickNodeAtScreen } from './interaction/picking';
import { SemanticLabelOverlay } from './renderer/labels2d';
import { WebGL2RendererBackend } from './renderer/webgl2-backend';
import { applyGalaxiaEstelarLayout, getDisplayPositions } from './visual/galaxy';
import { resolveEffectivePaletteMode, resolveHoloBackground } from './visual/palettes';
import {
  DEFAULT_CAMERA_STATE,
  DEFAULT_FILTER_STATE,
  DEFAULT_THEME_CONFIG,
  NodeFlag,
  type CameraState,
  type ConnectomeEngineOptions,
  type GraphDataset,
  type GraphFilterState,
  type GraphHostCallbacks,
  type GraphThemeConfig,
  type IRendererBackend,
  type ISimulationDriver,
  type LayoutSnapshot,
  type PathfinderResult,
  type RenderBackendPreference,
  type RenderBackendType,
  type RoiBridgeDiagnostic,
  type SimulationState,
} from './types';

const FOCUS_MASK_FILTER_KEYS: ReadonlyArray<keyof GraphFilterState> = [
  'enabledClusterIds',
  'focusMode',
  'focusNodeIndex',
  'focusHops',
  'focusSphereRadius',
  'hideOrphans',
  'lensMode',
  'enabledClasses',
  'enabledPredicates',
  'roiMode',
  'roiClusterIndices',
  'radarMode',
  'pathNodeIndices',
  'pathEdgeDirections',
];

/**
 * Devuelve `true` solo si el parche de filtros altera las máscaras por nodo/arista
 * (`nodeFocusState`, `edgeFocusState`, `nodeFlags`). Los filtros puramente GPU como
 * `edgeBudget`, `minEdgeWeight`, `showLabels` o `showSynapticPulses` NO requieren
 * recomputar máscaras ni subir VBOs.
 */
export function filterPatchNeedsFocusRecompute(patch: Partial<GraphFilterState>): boolean {
  for (let i = 0; i < FOCUS_MASK_FILTER_KEYS.length; i++) {
    const key = FOCUS_MASK_FILTER_KEYS[i]!;
    if (patch[key] !== undefined) return true;
  }
  return false;
}

/**
 * Controlador principal agnóstico del grafo conectoma 3D.
 * No adquiere `getContext('2d')` en el canvas principal para mantenerlo limpio para WebGPU / WebGL2.
 */
export class ConnectomeEngine {
  private readonly container: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ownsCanvas: boolean;
  private readonly labelCanvas: HTMLCanvasElement | null;
  private readonly ownsLabelCanvas: boolean;
  private readonly callbacks: GraphHostCallbacks;
  private readonly preferredBackend: RenderBackendPreference;

  private dataset: GraphDataset | null = null;
  private camera: CameraState;
  private filters: GraphFilterState;
  private theme: GraphThemeConfig;

  private activeBackend: RenderBackendType = 'none';
  private renderer: IRendererBackend | null = null;
  private simulation: ISimulationDriver | null = null;
  private orbit: InternalOrbitController | null = null;
  private labels: SemanticLabelOverlay | null = null;
  private readonly breadcrumbs = new BreadcrumbTrail(5);

  private resizeObserver: ResizeObserver | null = null;
  private widthCss = 1;
  private heightCss = 1;
  private dpr = 1;
  private dynamicScaleFactor = 1.0;
  private dynScaleTimer: ReturnType<typeof setTimeout> | null = null;

  private rafId: number | null = null;
  private loopRunning = false;
  private lastFrameMs = 0;
  private timeSec = 0;
  private fpsAccSec = 0;
  private fpsFrames = 0;
  private lastFps = 0;
  private disposed = false;
  /** El usuario movió la cámara manualmente: el auto-encuadre en frío deja de actuar. */
  private cameraTouchedByUser = false;
  /** El primer asentamiento en frío ya encuadró la escena; ajustes de slider no mueven la cámara. */
  private initialSettledFramed = false;
  private safeFrameMargins: SafeFrameMargins = { ...DEFAULT_SAFE_FRAME_MARGINS };
  private lastSafeFrame: SafeFrameResult | null = null;
  private layoutRadius = 260;
  private pendingResize = false;
  private pendingResizeW: number | undefined;
  private pendingResizeH: number | undefined;
  private lastHoverMs = 0;
  private readonly iosLeftEdgeGuardPx: number;

  constructor(options: ConnectomeEngineOptions) {
    this.container = options.container;
    this.callbacks = options.callbacks ?? {};
    this.preferredBackend = options.preferredBackend ?? 'auto';
    this.iosLeftEdgeGuardPx = options.iosLeftEdgeGuardPx ?? 0;

    this.theme = { ...DEFAULT_THEME_CONFIG, ...options.theme };
    this.filters = { ...DEFAULT_FILTER_STATE, ...options.filters };
    this.camera = {
      ...DEFAULT_CAMERA_STATE,
      ...options.initialCamera,
      position: [...(options.initialCamera?.position ?? DEFAULT_CAMERA_STATE.position)],
      target: [...(options.initialCamera?.target ?? DEFAULT_CAMERA_STATE.target)],
      up: [...(options.initialCamera?.up ?? DEFAULT_CAMERA_STATE.up)],
    };

    if (options.canvas) {
      this.canvas = options.canvas;
      this.ownsCanvas = false;
    } else {
      const canvas = document.createElement('canvas');
      canvas.className = 'c3d-canvas';
      canvas.setAttribute('aria-label', 'Grafo Conectoma 3D');
      this.container.appendChild(canvas);
      this.canvas = canvas;
      this.ownsCanvas = true;
    }

    this.applyCanvasBackground();
    this.canvas.style.touchAction = 'none';
    this.canvas.style.cursor = 'grab';

    if (options.labelCanvas) {
      this.labelCanvas = options.labelCanvas;
      this.ownsLabelCanvas = false;
      this.labels = new SemanticLabelOverlay(this.labelCanvas);
    } else {
      this.labelCanvas = null;
      this.ownsLabelCanvas = false;
    }

    this.observeResize();
    this.resize();
  }

  public getCanvas(): HTMLCanvasElement {
    return this.canvas;
  }

  public getActiveBackend(): RenderBackendType {
    return this.activeBackend;
  }

  public getPreferredBackend(): RenderBackendPreference {
    return this.preferredBackend;
  }

  public getDataset(): GraphDataset | null {
    return this.dataset;
  }

  public getRenderer(): IRendererBackend | null {
    return this.renderer;
  }

  public getSimulationDriver(): ISimulationDriver | null {
    return this.simulation;
  }

  public getOrbitController(): InternalOrbitController | null {
    return this.orbit;
  }

  public getFilterState(): GraphFilterState {
    return { ...this.filters };
  }

  public getThemeConfig(): GraphThemeConfig {
    return { ...this.theme };
  }

  public getCameraState(): CameraState {
    return {
      ...this.camera,
      position: [...this.camera.position],
      target: [...this.camera.target],
      up: [...this.camera.up],
    };
  }

  public getBreadcrumbs(): readonly number[] {
    return this.breadcrumbs.getItems();
  }

  /**
   * Inicializa el backend WebGL2, la capa de etiquetas 2D (si no existe) y el
   * controlador de cámara interna con picking sincronizado.
   */
  public async initializeWebGL2(enableOrbit = true): Promise<WebGL2RendererBackend> {
    this.assertNotDisposed();

    const backend = new WebGL2RendererBackend();
    await backend.initialize(this.canvas, this.theme);
    this.attachRenderer(backend);

    if (!this.labels) {
      const overlay = document.createElement('canvas');
      overlay.className = 'c3d-label-canvas';
      overlay.setAttribute('aria-hidden', 'true');
      overlay.style.position = 'absolute';
      overlay.style.inset = '0';
      overlay.style.width = '100%';
      overlay.style.height = '100%';
      overlay.style.pointerEvents = 'none';
      this.container.appendChild(overlay);
      this.labels = new SemanticLabelOverlay(overlay);
      (this as unknown as { labelCanvas: HTMLCanvasElement; ownsLabelCanvas: boolean }).labelCanvas = overlay;
      (this as unknown as { ownsLabelCanvas: boolean }).ownsLabelCanvas = true;
      this.labels.resize(this.widthCss, this.heightCss, this.getRawDpr());
    }

    if (enableOrbit && !this.orbit) {
      this.orbit = new InternalOrbitController({
        element: this.canvas,
        keyboardScope: this.container,
        initialRadius: Math.hypot(
          this.camera.position[0] - this.camera.target[0],
          this.camera.position[1] - this.camera.target[1],
          this.camera.position[2] - this.camera.target[2],
        ) || 260,
        fovDeg: this.camera.fovDeg,
        iosLeftEdgeGuardPx: this.iosLeftEdgeGuardPx,
        onUserInput: () => {
          this.cameraTouchedByUser = true;
        },
        callbacks: {
          onMove: () => this.triggerDynamicDpr(),
          onTap: (cx, cy, pointerType) => this.handlePointerTap(cx, cy, false, pointerType),
          onDoubleTap: (cx, cy, pointerType) => this.handlePointerTap(cx, cy, true, pointerType),
          onLongPress: (cx, cy) => this.handlePointerContext(cx, cy),
          onContextMenu: (cx, cy) => this.handlePointerContext(cx, cy),
          onHover: (cx, cy) => this.handlePointerHover(cx, cy),
        },
      });
      this.orbit.setViewport(this.widthCss, this.heightCss);
      this.orbit.setLayoutRadius(this.layoutRadius);
    }

    return backend;
  }

  public startLoop(): void {
    this.assertNotDisposed();
    if (this.loopRunning) return;
    this.loopRunning = true;
    this.lastFrameMs = performance.now();
    this.scheduleNextFrame();
  }

  public stopLoop(): void {
    this.loopRunning = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  public setDataset(dataset: GraphDataset): void {
    this.assertNotDisposed();
    ensureDatasetCsr(dataset);
    this.dataset = dataset;

    computeFocusAndLensMasks(dataset, this.filters);
    dataset.positionsRevision = (dataset.positionsRevision ?? 0) + 1;
    this.rebuildVisualOverlay();
    this.renderer?.uploadDataset(dataset);
    this.simulation?.load(dataset);
    this.simulation?.setLayoutVisuals?.({
      leafOrbit: this.theme.leafOrbit ?? DEFAULT_THEME_CONFIG.leafOrbit ?? 0.00,
      edgeBundling: this.theme.edgeBundling ?? DEFAULT_THEME_CONFIG.edgeBundling ?? 0.90,
    });

    // Arranque en frío: encuadrar todo el grafo respetando los márgenes del HUD.
    this.cameraTouchedByUser = false;
    this.initialSettledFramed = false;
    this.frameAllNodes({ animate: false });

    this.emitMetrics(0);
  }

  public syncPositionsToRenderer(simState?: SimulationState): void {
    if (!this.dataset || !this.renderer) return;
    this.dataset.positionsRevision = (this.dataset.positionsRevision ?? 0) + 1;
    this.rebuildVisualOverlay();
    this.renderer.syncDynamicBuffers(this.dataset.buffers);
    // Mientras el layout se asienta por primera vez y el usuario no ha navegado, seguir el encuadre global.
    // Una vez asentado inicialmente, los sliders visuales (p. ej. Órbitas de hojas) no desplazan la cámara.
    if (!this.cameraTouchedByUser && !this.initialSettledFramed) {
      this.frameAllNodes({ animate: false });
      if (simState === 'settled') this.initialSettledFramed = true;
    }
  }

  /**
   * Ruta rápida para actualizaciones solo de puntos de control HEB (p. ej. slider
   * `Tractografía`): sube únicamente `bufEdgePc` / `bufEdgePc2` sin copiar posiciones ni re-encuadrar.
   */
  public syncControlPointsToRenderer(): void {
    if (!this.dataset || !this.renderer) return;
    if (this.theme.galaxiaEstelar) {
      this.rebuildVisualOverlay();
    }
    if (this.renderer.syncControlPoints) {
      this.renderer.syncControlPoints(this.dataset.buffers);
    } else {
      this.renderer.syncDynamicBuffers(this.dataset.buffers);
    }
  }

  public refreshRendererDataset(dataset?: GraphDataset): void {
    if (dataset) this.dataset = dataset;
    if (!this.dataset) return;
    this.rebuildVisualOverlay();
    this.renderer?.uploadDataset(this.dataset);
  }

  public recomputeFocusMasks(): RoiBridgeDiagnostic | null {
    if (!this.dataset) return null;
    const diag = computeFocusAndLensMasks(this.dataset, this.filters);
    this.renderer?.syncFocusAndFlags?.(this.dataset.buffers);
    return diag;
  }

  public selectNode(nodeIndex: number | null, addToBreadcrumbs = true): RoiBridgeDiagnostic | null {
    this.assertNotDisposed();
    if (!this.dataset) return null;

    if (nodeIndex === null || nodeIndex < 0 || nodeIndex >= this.dataset.buffers.nodeCount) {
      this.filters = {
        ...this.filters,
        focusNodeIndex: null,
        focusMode: this.filters.focusMode === 'neighborhood' ? 'global' : this.filters.focusMode,
      };
      const diag = this.recomputeFocusMasks();
      this.callbacks.onSelectNode?.(null);
      return diag;
    }

    if (addToBreadcrumbs) {
      this.breadcrumbs.push(nodeIndex);
    }

    const nextMode =
      this.filters.focusMode === 'global' && (this.filters.pathNodeIndices?.length ?? 0) < 2
        ? 'neighborhood'
        : this.filters.focusMode;

    this.filters = {
      ...this.filters,
      focusNodeIndex: nodeIndex,
      focusMode: nextMode,
    };
    const diag = this.recomputeFocusMasks();
    this.callbacks.onSelectNode?.(this.dataset.nodes[nodeIndex] ?? null);
    return diag;
  }

  public flyToNode(nodeIndex: number, dist = 16): void {
    if (!this.dataset || !this.orbit) return;
    if (nodeIndex < 0 || nodeIndex >= this.dataset.buffers.nodeCount) return;
    const pos = getDisplayPositions(this.dataset);
    const scaled = dist * Math.max(0.25, this.layoutRadius / 260);
    this.orbit.flyTo(pos[nodeIndex * 3]!, pos[nodeIndex * 3 + 1]!, pos[nodeIndex * 3 + 2]!, scaled);
  }

  /**
   * Vista global. Sin argumento explícito encuadra todos los nodos con márgenes
   * seguros para el HUD; un radio explícito conserva el comportamiento previo.
   */
  public resetCamera(radius?: number): void {
    this.cameraTouchedByUser = false;
    this.initialSettledFramed = true;
    if (radius === undefined && this.frameAllNodes({ animate: true })) return;
    this.orbit?.reset(radius ?? this.layoutRadius);
  }

  public setSafeFrameMargins(margins: Partial<SafeFrameMargins>): void {
    this.safeFrameMargins = { ...this.safeFrameMargins, ...margins };
  }

  public getLastSafeFrame(): SafeFrameResult | null {
    return this.lastSafeFrame;
  }

  /** Encuadra la esfera envolvente de todos los nodos visibles dentro del área libre de HUD. */
  public frameAllNodes(options: { animate?: boolean } = {}): boolean {
    const ds = this.dataset;
    if (!ds || !this.orbit) return false;
    const b = ds.buffers;
    const positions =
      ds.visualPositions && ds.visualPositions.length === b.nodePositions.length ? ds.visualPositions : b.nodePositions;
    const flags = b.nodeFlags;
    const frame = computeSafeFrame({
      positions,
      nodeCount: b.nodeCount,
      skip: (i) => ((flags[i] ?? 0) & NodeFlag.FUTURE) !== 0,
      aspect: this.widthCss / Math.max(1, this.heightCss),
      fovDeg: this.camera.fovDeg,
      padding: 2.5,
    });
    if (!frame) return false;
    // márgenes configurables: recalcular si difieren de los valores por defecto
    const m = this.safeFrameMargins;
    const custom =
      m.top !== DEFAULT_SAFE_FRAME_MARGINS.top ||
      m.bottom !== DEFAULT_SAFE_FRAME_MARGINS.bottom ||
      m.side !== DEFAULT_SAFE_FRAME_MARGINS.side;
    const finalFrame = custom
      ? computeSafeFrame({
          positions,
          nodeCount: b.nodeCount,
          skip: (i) => ((flags[i] ?? 0) & NodeFlag.FUTURE) !== 0,
          aspect: this.widthCss / Math.max(1, this.heightCss),
          fovDeg: this.camera.fovDeg,
          padding: 2.5,
          margins: m,
        }) ?? frame
      : frame;
    this.lastSafeFrame = finalFrame;
    this.layoutRadius = Math.max(1, finalFrame.radius);
    this.orbit.setLayoutRadius(this.layoutRadius);
    if (this.renderer instanceof WebGL2RendererBackend) {
      this.renderer.setLayoutRadius(this.layoutRadius);
    }
    const [tx, ty, tz] = finalFrame.target;
    if (options.animate) this.orbit.frameTo(tx, ty, tz, finalFrame.distance);
    else this.orbit.snapTo(tx, ty, tz, finalFrame.distance);
    return true;
  }

  public togglePinNode(nodeIndex: number): boolean {
    if (!this.dataset) return false;
    if (nodeIndex < 0 || nodeIndex >= this.dataset.buffers.nodeCount) return false;

    const flags = this.dataset.buffers.nodeFlags;
    const nextPinned = ((flags[nodeIndex] ?? 0) & NodeFlag.PINNED) === 0;
    flags[nodeIndex] = nextPinned
      ? flags[nodeIndex]! | NodeFlag.PINNED
      : flags[nodeIndex]! & ~NodeFlag.PINNED;

    const node = this.dataset.nodes[nodeIndex];
    if (node) node.isPinned = nextPinned;

    const pos = this.dataset.buffers.nodePositions;
    this.simulation?.setPinned(nodeIndex, nextPinned, [
      pos[nodeIndex * 3]!,
      pos[nodeIndex * 3 + 1]!,
      pos[nodeIndex * 3 + 2]!,
    ]);
    this.renderer?.syncFocusAndFlags?.(this.dataset.buffers);
    if (node) this.callbacks.onPinNodeChange?.(node, nextPinned);
    return nextPinned;
  }

  public findPath(startIdx: number, endIdx: number): PathfinderResult | null {
    if (!this.dataset) return null;
    const res = findShortestPathCSR(this.dataset, startIdx, endIdx);
    if (res.found) {
      this.filters = {
        ...this.filters,
        pathNodeIndices: res.nodes,
        pathEdgeDirections: res.edgeDirections,
      };
      this.recomputeFocusMasks();
    }
    return res;
  }

  public clearPath(): void {
    this.filters = {
      ...this.filters,
      pathNodeIndices: [],
      pathEdgeDirections: new Map(),
    };
    this.recomputeFocusMasks();
  }

  public updateFilters(patch: Partial<GraphFilterState>): RoiBridgeDiagnostic | null {
    this.assertNotDisposed();
    this.filters = { ...this.filters, ...patch };
    if (!filterPatchNeedsFocusRecompute(patch)) return null;
    return this.recomputeFocusMasks();
  }

  public updateTheme(patch: Partial<GraphThemeConfig>): void {
    this.assertNotDisposed();
    this.theme = { ...this.theme, ...patch };
    this.applyCanvasBackground();
    if (patch.baseDpr !== undefined) {
      this.resize();
    }
    if (patch.galaxiaEstelar !== undefined) {
      this.rebuildVisualOverlay();
      this.syncPositionsToRenderer('settled');
    }
    if (patch.leafOrbit !== undefined || patch.edgeBundling !== undefined) {
      const layoutPatch: { leafOrbit?: number; edgeBundling?: number } = {};
      if (patch.leafOrbit !== undefined) layoutPatch.leafOrbit = this.theme.leafOrbit ?? DEFAULT_THEME_CONFIG.leafOrbit ?? 0.00;
      if (patch.edgeBundling !== undefined) layoutPatch.edgeBundling = this.theme.edgeBundling ?? DEFAULT_THEME_CONFIG.edgeBundling ?? 0.90;
      this.simulation?.setLayoutVisuals?.(layoutPatch);
    }
  }

  private applyCanvasBackground(): void {
    const palette = resolveEffectivePaletteMode(this.theme);
    this.canvas.style.backgroundColor = resolveHoloBackground(palette, this.theme.backgroundColorHex);
  }

  private rebuildVisualOverlay(): void {
    if (!this.dataset) return;
    if (!this.theme.galaxiaEstelar) {
      this.dataset.visualPositions = undefined;
      this.dataset.visualControlPoints = undefined;
      this.dataset.visualControlPoints2 = undefined;
      this.dataset.visualCentroids = undefined;
      return;
    }
    const b = this.dataset.buffers;
    if (!this.dataset.visualPositions || this.dataset.visualPositions.length !== b.nodePositions.length) {
      this.dataset.visualPositions = new Float32Array(b.nodePositions.length);
    }
    if (!this.dataset.visualControlPoints || this.dataset.visualControlPoints.length !== b.edgeControlPoints.length) {
      this.dataset.visualControlPoints = new Float32Array(b.edgeControlPoints.length);
    }
    const cp2 = b.edgeControlPoints2;
    if (cp2 && (!this.dataset.visualControlPoints2 || this.dataset.visualControlPoints2.length !== cp2.length)) {
      this.dataset.visualControlPoints2 = new Float32Array(cp2.length);
    }
    if (!this.dataset.visualCentroids || this.dataset.visualCentroids.length < 16 * 3) {
      this.dataset.visualCentroids = new Float32Array(16 * 3);
    }
    applyGalaxiaEstelarLayout({
      nodeCount: b.nodeCount,
      positions: b.nodePositions,
      clusterIds: b.nodeClusterIds,
      clusterCount: Math.max(16, b.clusterCount),
      outPositions: this.dataset.visualPositions,
      outCentroids: this.dataset.visualCentroids,
      edgeCount: b.edgeCount,
      edgeSources: b.edgeSources,
      edgeTargets: b.edgeTargets,
      edgeControlPoints: b.edgeControlPoints,
      outControlPoints: this.dataset.visualControlPoints,
      edgeControlPoints2: b.edgeControlPoints2,
      outControlPoints2: this.dataset.visualControlPoints2,
    });
  }

  public setCameraState(patch: Partial<CameraState>): void {
    this.assertNotDisposed();
    this.camera = { ...this.camera, ...patch };
  }

  public attachRenderer(renderer: IRendererBackend): void {
    this.assertNotDisposed();
    this.renderer?.dispose();
    this.renderer = renderer;
    this.activeBackend = renderer.kind;
    this.renderer.resize(this.widthCss, this.heightCss, this.dpr);
    if (this.renderer instanceof WebGL2RendererBackend) {
      this.renderer.setLayoutRadius(this.layoutRadius);
    }
    if (this.dataset) {
      this.renderer.uploadDataset(this.dataset);
    }
    this.callbacks.onBackendReady?.(this.activeBackend);
  }

  public attachSimulationDriver(driver: ISimulationDriver): void {
    this.assertNotDisposed();
    this.simulation?.dispose();
    this.simulation = driver;
    if (this.dataset) {
      this.simulation.load(this.dataset);
      this.simulation.setLayoutVisuals?.({
        leafOrbit: this.theme.leafOrbit ?? DEFAULT_THEME_CONFIG.leafOrbit ?? 0.00,
        edgeBundling: this.theme.edgeBundling ?? DEFAULT_THEME_CONFIG.edgeBundling ?? 0.90,
      });
    }
  }

  public resize(explicitWidth?: number, explicitHeight?: number): void {
    if (this.disposed) return;
    this.pendingResizeW = explicitWidth;
    this.pendingResizeH = explicitHeight;
    if (this.loopRunning) {
      this.pendingResize = true;
      return;
    }
    this.applyResize(explicitWidth, explicitHeight);
  }

  private applyResize(explicitWidth?: number, explicitHeight?: number): void {
    if (this.disposed) return;

    const width = Math.max(1, Math.floor(explicitWidth ?? this.container.clientWidth));
    const height = Math.max(1, Math.floor(explicitHeight ?? this.container.clientHeight));
    const rawDpr = this.getRawDpr();
    const maxDpr = this.theme.baseDpr ?? 1.25;
    const dpr = Math.min(rawDpr, maxDpr) * this.dynamicScaleFactor;
    const pixelW = Math.max(1, Math.floor(width * dpr));
    const pixelH = Math.max(1, Math.floor(height * dpr));

    const sizeChanged =
      width !== this.widthCss ||
      height !== this.heightCss ||
      dpr !== this.dpr ||
      this.canvas.width !== pixelW ||
      this.canvas.height !== pixelH;
    if (!sizeChanged) return;

    this.widthCss = width;
    this.heightCss = height;
    this.dpr = dpr;

    if (this.canvas.width !== pixelW) this.canvas.width = pixelW;
    if (this.canvas.height !== pixelH) this.canvas.height = pixelH;
    const cssW = `${width}px`;
    const cssH = `${height}px`;
    if (this.canvas.style.width !== cssW) this.canvas.style.width = cssW;
    if (this.canvas.style.height !== cssH) this.canvas.style.height = cssH;

    this.orbit?.setViewport(width, height);
    this.renderer?.resize(width, height, dpr);
    this.labels?.resize(width, height, rawDpr);
  }

  public exportLayoutSnapshot(): LayoutSnapshot | null {
    if (!this.dataset) return null;

    const { datasetId, schemaVersion, nodes, clusters, buffers } = this.dataset;
    const pinnedNodeIds: string[] = [];

    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (node && ((buffers.nodeFlags[i] ?? 0) & NodeFlag.PINNED) !== 0) {
        pinnedNodeIds.push(node.id);
      }
    }

    return {
      schemaVersion,
      datasetId,
      updatedAt: Date.now(),
      nodeIds: nodes.map((n) => n.id),
      pinnedNodeIds,
      clusterIds: clusters.map((c) => c.id),
      positionsBase64: encodeFloat32ToBase64(buffers.nodePositions),
      clusterCentroidsBase64: encodeFloat32ToBase64(buffers.clusterCentroids),
    };
  }

  public applyLayoutSnapshot(snapshot: LayoutSnapshot): boolean {
    if (!this.dataset || snapshot.datasetId !== this.dataset.datasetId) {
      return false;
    }

    const { nodes, clusters, buffers } = this.dataset;
    const decodedPositions = decodeBase64ToFloat32(snapshot.positionsBase64);
    const decodedCentroids = decodeBase64ToFloat32(snapshot.clusterCentroidsBase64);

    if (decodedPositions.length !== snapshot.nodeIds.length * 3) return false;
    if (decodedCentroids.length !== snapshot.clusterIds.length * 3) return false;

    const nodeIndexById = new Map<string, number>();
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (node) nodeIndexById.set(node.id, i);
    }

    const pinnedSet = new Set(snapshot.pinnedNodeIds);
    for (let i = 0; i < snapshot.nodeIds.length; i++) {
      const id = snapshot.nodeIds[i];
      if (id === undefined) continue;
      const targetIdx = nodeIndexById.get(id);
      if (targetIdx === undefined) continue;

      const srcOffset = i * 3;
      const dstOffset = targetIdx * 3;
      buffers.nodePositions[dstOffset] = decodedPositions[srcOffset] ?? 0;
      buffers.nodePositions[dstOffset + 1] = decodedPositions[srcOffset + 1] ?? 0;
      buffers.nodePositions[dstOffset + 2] = decodedPositions[srcOffset + 2] ?? 0;

      if (pinnedSet.has(id)) {
        buffers.nodeFlags[targetIdx] = (buffers.nodeFlags[targetIdx] ?? 0) | NodeFlag.PINNED;
      }
    }

    const clusterIndexById = new Map<string, number>();
    for (let i = 0; i < clusters.length; i++) {
      const cluster = clusters[i];
      if (cluster) clusterIndexById.set(cluster.id, i);
    }

    for (let i = 0; i < snapshot.clusterIds.length; i++) {
      const id = snapshot.clusterIds[i];
      if (id === undefined) continue;
      const targetIdx = clusterIndexById.get(id);
      if (targetIdx === undefined) continue;

      const srcOffset = i * 3;
      const dstOffset = targetIdx * 3;
      buffers.clusterCentroids[dstOffset] = decodedCentroids[srcOffset] ?? 0;
      buffers.clusterCentroids[dstOffset + 1] = decodedCentroids[srcOffset + 1] ?? 0;
      buffers.clusterCentroids[dstOffset + 2] = decodedCentroids[srcOffset + 2] ?? 0;
    }

    this.renderer?.syncDynamicBuffers(buffers);
    return true;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.stopLoop();
    if (this.dynScaleTimer !== null) {
      clearTimeout(this.dynScaleTimer);
      this.dynScaleTimer = null;
    }

    this.resizeObserver?.disconnect();
    this.resizeObserver = null;

    this.orbit?.dispose();
    this.orbit = null;

    this.simulation?.dispose();
    this.simulation = null;

    this.renderer?.dispose();
    this.renderer = null;

    this.labels?.clear();
    this.labels = null;

    this.dataset = null;
    this.activeBackend = 'none';

    if (this.ownsCanvas && this.canvas.parentElement === this.container) {
      this.container.removeChild(this.canvas);
    }
    if (
      this.ownsLabelCanvas &&
      this.labelCanvas &&
      this.labelCanvas.parentElement === this.container
    ) {
      this.container.removeChild(this.labelCanvas);
    }
  }

  private scheduleNextFrame(): void {
    if (!this.loopRunning || this.disposed) return;
    this.rafId = requestAnimationFrame(this.onAnimationFrame);
  }

  private readonly onAnimationFrame = (nowMs: number): void => {
    if (!this.loopRunning || this.disposed) return;

    const dtSec = Math.min(0.05, Math.max(0.001, (nowMs - this.lastFrameMs) * 0.001));
    this.lastFrameMs = nowMs;

    if (this.pendingResize) {
      this.pendingResize = false;
      this.applyResize(this.pendingResizeW, this.pendingResizeH);
    }

    // Pausar render cuando la pestaña/vista no está visible (ahorro de batería en iOS)
    const isHidden = typeof document !== 'undefined' && document.hidden;
    if (!isHidden && this.widthCss > 0 && this.heightCss > 0) {
      this.timeSec += dtSec;

      if ((this.theme.injectPulse ?? 0) > 0) {
        this.theme.injectPulse = Math.max(0, (this.theme.injectPulse ?? 0) - dtSec * 0.28);
      }

      this.orbit?.update(dtSec, nowMs, this.camera);
      this.renderer?.renderFrame(this.camera, this.filters, this.theme, this.timeSec);

      if (this.labels && this.renderer instanceof WebGL2RendererBackend) {
        this.labels.render(
          this.dataset,
          this.camera,
          this.filters,
          this.renderer.getViewProjectionMatrix(),
          nowMs,
          this.layoutRadius,
        );
      }

      this.fpsAccSec += dtSec;
      this.fpsFrames++;
      if (this.fpsAccSec >= 0.4) {
        this.lastFps = Math.round(this.fpsFrames / this.fpsAccSec);
        const frameTimeMs = (this.fpsAccSec / Math.max(1, this.fpsFrames)) * 1000;
        this.fpsAccSec = 0;
        this.fpsFrames = 0;
        this.emitMetrics(frameTimeMs);
      }
    }

    this.scheduleNextFrame();
  };

  private pickAtClient(
    clientX: number,
    clientY: number,
    pointerType?: string,
    tolerancePx?: number,
  ): number {
    if (!this.dataset || !(this.renderer instanceof WebGL2RendererBackend)) return -1;
    const rect = this.canvas.getBoundingClientRect();
    return pickNodeAtScreen(
      this.dataset,
      this.renderer.getViewProjectionMatrix(),
      rect.width,
      rect.height,
      clientX - rect.left,
      clientY - rect.top,
      this.theme,
      this.filters,
      tolerancePx,
      {
        fovDeg: this.camera.fovDeg,
        sphereStyle: this.theme.sphereStyle ?? 1,
        hubHierarchy: this.theme.hubHierarchy ?? 0.60,
        pointerKind: pointerType === 'touch' ? 'touch' : 'mouse',
        cameraPosition: this.camera.position,
      },
    );
  }

  private handlePointerHover(clientX: number, clientY: number): void {
    const now = performance.now();
    if (now - this.lastHoverMs < 32) return;
    this.lastHoverMs = now;
    const hit = this.pickAtClient(clientX, clientY, 'mouse');
    this.orbit?.setHoverCursor(hit >= 0);
  }

  private handlePointerTap(
    clientX: number,
    clientY: number,
    isDoubleTap: boolean,
    pointerType?: string,
  ): void {
    if (!this.dataset || !(this.renderer instanceof WebGL2RendererBackend)) return;
    const hit = this.pickAtClient(clientX, clientY, pointerType);

    if (hit < 0) {
      if (!isDoubleTap && this.filters.focusNodeIndex !== null) {
        this.selectNode(null, false);
      }
      return;
    }

    const node = this.dataset.nodes[hit];
    if (isDoubleTap && node) {
      this.selectNode(hit, true);
      this.flyToNode(hit, 14);
      this.callbacks.onOpenNote?.(node);
    } else {
      this.selectNode(hit, true);
    }
  }

  private handlePointerContext(clientX: number, clientY: number): void {
    if (!this.dataset || !(this.renderer instanceof WebGL2RendererBackend)) return;
    const hit = this.pickAtClient(clientX, clientY, 'mouse', 8);
    if (hit < 0) return;
    const node = this.dataset.nodes[hit];
    if (!node) return;

    if (this.callbacks.onOpenNodeMenu) {
      this.callbacks.onOpenNodeMenu({ node, clientX, clientY });
    } else {
      this.togglePinNode(hit);
    }
  }

  private triggerDynamicDpr(): void {
    if (this.dynamicScaleFactor !== 0.85) {
      this.dynamicScaleFactor = 0.85;
      this.resize();
    }
    if (this.dynScaleTimer !== null) clearTimeout(this.dynScaleTimer);
    this.dynScaleTimer = setTimeout(() => {
      this.dynamicScaleFactor = 1.0;
      this.resize();
    }, 180);
  }

  private emitMetrics(frameTimeMs: number): void {
    if (!this.dataset || !this.callbacks.onMetrics) return;
    const gl2 = this.renderer instanceof WebGL2RendererBackend ? this.renderer : null;
    this.callbacks.onMetrics({
      backend: this.activeBackend,
      simulationState: this.simulation?.state ?? 'idle',
      simulationEnergy: this.simulation?.energy ?? 0,
      fps: this.lastFps,
      frameTimeMs,
      drawCalls: gl2 ? gl2.getLastDrawCalls() : 0,
      totalNodes: this.dataset.buffers.nodeCount,
      visibleNodes: this.dataset.buffers.nodeCount,
      totalEdges: this.dataset.buffers.edgeCount,
      visibleEdges: gl2 ? gl2.getLastVisibleEdges() : this.dataset.buffers.edgeCount,
    });
  }

  private getRawDpr(): number {
    return typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
  }

  private observeResize(): void {
    if (typeof ResizeObserver === 'undefined') return;
    this.resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      this.resize(entry.contentRect.width, entry.contentRect.height);
    });
    this.resizeObserver.observe(this.container);
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new Error('ConnectomeEngine ya fue destruido (dispose).');
    }
  }
}

function encodeFloat32ToBase64(array: Float32Array): string {
  const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
  let binary = '';
  const chunkSize = 0x8000;

  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function decodeBase64ToFloat32(base64: string): Float32Array {
  if (!base64) return new Float32Array(0);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Float32Array(bytes.buffer);
}
