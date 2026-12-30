/**
 * Contratos agnósticos de datos y render para el grafo conectoma 3D.
 * Regla: CERO imports de `obsidian` o módulos de Node.js.
 * Diseñado con buffers planos (SoA) para escalar a 10,000–15,000+ nodos sin GC por frame.
 */

export type Vec3Tuple = [number, number, number];
export type RgbTuple = [number, number, number];

export type RenderBackendPreference = 'auto' | 'webgpu' | 'webgl2';
export type RenderBackendType = 'webgpu' | 'webgl2' | 'none';

export type SimulationState = 'idle' | 'running' | 'cooling' | 'settled';

export type ClusterSourceType = 'folder' | 'tag' | 'semantic' | 'leiden' | 'mixed';

export type FocusMode = 'global' | 'sphere' | 'neighborhood';

export type LensMode = 'topics' | 'recency' | 'bridges' | 'density' | 'classes';

/** 0=Vidrio, 1=Luz, 2=Blanco, 3=Anillo, 4=Mate, 5=Agujero Negro */
export type SphereStyle = 0 | 1 | 2 | 3 | 4 | 5;

export type VisualThemeId = 'obsidian' | 'cosmic' | 'metallic' | 'blackhole';

export type ColorPaletteMode = 'cosmic' | 'metallic' | 'stellar' | 'oklch' | 'holo-neuronal' | 'sinapsis-bio';

export type ToneMapperId = 'peak' | 'agx';

export type LayoutMode = 'organic' | 'galactic';

export type TagNodeMode = 'off' | 'classic' | 'selective';

/** Bitmask para `GraphSimulationBuffers.nodeFlags` (Uint8Array). */
export const NodeFlag = {
  NONE: 0,
  PINNED: 1 << 0,
  HIDDEN: 1 << 1,
  FOCUSED: 1 << 2,
  NEIGHBOR: 1 << 3,
  BRIDGE: 1 << 4,
  SELECTED: 1 << 5,
  HUB: 1 << 6,
  FUTURE: 1 << 7,
} as const;

/** Bitmask auxiliar para `GraphSimulationBuffers.nodeAuxFlags` (Uint8Array). */
export const AuxNodeFlag = {
  NONE: 0,
  PERIPHERAL: 1 << 0,
  NEWLY_INJECTED: 1 << 1,
} as const;

/** Bitmask para `GraphSimulationBuffers.edgeKindFlags` (Uint8Array). */
export const EdgeKindFlag = {
  EXPLICIT_LINK: 1 << 0,
  EMBED: 1 << 1,
  SHARED_TAG: 1 << 2,
  SEMANTIC: 1 << 3,
  BIDIRECTIONAL: 1 << 4,
  FUTURE_LINK: 1 << 5,
  TYPED_PREDICATE: 1 << 6,
} as const;

/** Dirección de arista vista desde un nodo en CSR (`csrDir`). */
export const EdgeDirection = {
  OUTGOING: 1,
  INCOMING: 2,
  BIDIRECTIONAL: 3,
} as const;

/** Metadatos fríos de un nodo (no mutar objetos de posición por frame). */
export interface GraphNode {
  index: number;
  id: string;
  label: string;
  clusterId: number;
  secondaryClusterIds?: number[];
  hostRef?: string;
  domain?: string;
  tags?: string[];
  /** Conceptos semánticos asociados (p. ej. desde el campo concepts del índice maestro); usados para nombrar comunidades. */
  concepts?: string[];
  degree: number;
  isPinned?: boolean;
  isHub?: boolean;
  isBridge?: boolean;
  isFuture?: boolean;
  recency?: number;
  infoDensity?: number;
  bridgeScore?: number;
  ontologyClass?: string;
  classIndex?: number;
  subtipo?: string;
  registro?: string;
  sourceId?: string;
  sourceSha256?: string;
  /** ID de registro de clasificación (`ESC-0001`, `CHAT-0001`, …), independiente de la etiqueta visible. */
  registryId?: string;
  typedOutgoing?: Array<{ predicate: string; targetId: string; targetLabel: string }>;
  typedIncoming?: Array<{ predicate: string; sourceId: string; sourceLabel: string }>;
}

/** Metadatos fríos de una arista (los extremos en runtime viven en Uint32Array). */
export interface GraphEdge {
  index: number;
  sourceIndex: number;
  targetIndex: number;
  weight: number;
  kindFlags: number;
  predicate?: string;
}

/** Campo asociativo / comunidad emergente (`c_k`) que agrupa neuronas relacionadas. */
export interface FieldCluster {
  index: number;
  id: string;
  label: string;
  sourceType: ClusterSourceType;
  colorHex: string;
  colorRgb: RgbTuple;
  centroid: Vec3Tuple;
  attractorStrength: number;
  radius: number;
  memberCount: number;
  enabled?: boolean;
  roiSelected?: boolean;
}

/** Estructura CSR (Compressed Sparse Row) para vecindarios y BFS sin GC. */
export interface CsrAdjacency {
  offsets: Uint32Array;
  neighbors: Uint32Array;
  edgeIndices: Uint32Array;
  directions: Uint8Array;
  weights: Float32Array;
}

/**
 * Buffers planos SoA (Structure of Arrays) listos para WebGPU/WebGL2 y transferibles
 * a Web Worker (zero-copy via Transferable).
 */
export interface GraphSimulationBuffers {
  nodeCount: number;
  edgeCount: number;
  clusterCount: number;

  nodePositions: Float32Array;
  nodeVelocities: Float32Array;
  nodeClusterIds: Uint32Array;
  nodeClusterL0: Uint32Array;
  nodeWeights: Float32Array;
  nodeRadii: Float32Array;
  nodeFlags: Uint8Array;
  nodeAuxFlags: Uint8Array;
  nodeClassIds: Uint8Array;

  // Atributos analíticos y físicos v4/v5 (0..1 salvo masses)
  nodeMasses: Float32Array;
  nodeRecency: Float32Array;
  nodeBridgeScore: Float32Array;
  /** Coeficiente de participación Guimerà–Amaral `P_i` ∈ [0, 1]. */
  nodeParticipationPi: Float32Array;
  /** Entropía de mezcla inter-comunidad (nats), 0 si el nodo es intra-cluster. */
  nodeMixEntropy: Float32Array;
  nodeInfoDensity: Float32Array;
  nodeFocusState: Float32Array;
  nodeTemperatures: Float32Array;

  edgeSources: Uint32Array;
  edgeTargets: Uint32Array;
  edgeWeights: Float32Array;
  edgeKindFlags: Uint8Array;
  /** Predicado empaquetado (`relType` 0–15) para `aMeta.w` bits 8–11. 0 = ausente. */
  edgeRelType: Uint8Array;
  /** Factor de emisividad `n_bundle^{-0.6}` por arista. */
  edgeBundleDensity: Float32Array;
  /** 0 = fibra U intra-cluster; 1 = autopista comisural inter-cluster. */
  edgeFiberClass: Float32Array;
  /** Distancia de hop BFS desde hubs (0 = hub, 255 = no alcanzado). */
  nodeHopDist?: Uint8Array;
  /** Hop empaquetado por arista: `hopSrc + hopDst * 0.1`. */
  edgeHopPacked?: Float32Array;
  edgeControlPoints: Float32Array;
  /** Segundo punto de control cúbico (`E * 3`). Ausente ⇒ render cuadrático clásico. */
  edgeControlPoints2?: Float32Array;
  edgeFocusState: Float32Array; // stride 2: [focus, dirMode]

  clusterCentroids: Float32Array;
  clusterColorsRgb: Float32Array;
  clusterRadii: Float32Array;
}

export interface GraphDataset {
  schemaVersion: number;
  datasetId: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  clusters: FieldCluster[];
  buffers: GraphSimulationBuffers;
  csr?: CsrAdjacency;
  /** Overlay visual (Galaxia Estelar). El layout físico permanece en `buffers.nodePositions`. */
  visualPositions?: Float32Array;
  visualControlPoints?: Float32Array;
  visualControlPoints2?: Float32Array;
  visualCentroids?: Float32Array;
  /** Revisión monótona de posiciones/overlay; el backend omite copias P0/P1 si no cambia. */
  positionsRevision?: number;
  generatedAt: number;
  ontologyVersion?: number;
  indiceMeta?: {
    schemaVersion?: string | number;
    generatedAt?: string;
    nodeCount?: number;
    edgeCount?: number;
  };
}

export interface CameraState {
  position: Vec3Tuple;
  target: Vec3Tuple;
  up: Vec3Tuple;
  fovDeg: number;
  near: number;
  far: number;
  zoom: number;
}

export interface GraphFilterState {
  minEdgeWeight: number;
  enabledClusterIds: string[] | null;
  focusMode: FocusMode;
  focusNodeIndex: number | null;
  focusHops: 1 | 2;
  focusSphereRadius: number;
  searchQuery: string;
  hideOrphans: boolean;
  showLabels: boolean;
  maxVisibleLabels: number;
  showSynapticPulses: boolean;
  lensMode?: LensMode;
  enabledClasses?: string[] | null;
  enabledPredicates?: string[] | null;
  roiMode?: boolean;
  roiClusterIndices?: number[];
  radarMode?: boolean;
  pathNodeIndices?: number[];
  pathEdgeDirections?: Map<number, 4 | 5>;
  edgeBudget?: number;
}

export interface GraphThemeConfig {
  backgroundColorHex: string;
  useAdditiveBlending: boolean;
  edgeCurvature: number;
  globalOpacityRange: [number, number];
  focusOpacityRange: [number, number];
  nodeSizeRange: [number, number];
  breathingAmplitude: number;
  breathingFrequencyHz: number;
  synapticPulseSpeed: number;
  synapticPulseIntensity: number;
  labelMaxDistance: number;
  defaultClusterPalette: string[];
  // Calibración v3.2 / v4 / v5
  sphereStyle?: SphereStyle;
  nodeSizeScale?: number;
  hubScale?: number;
  restBrightness?: number;
  colorSaturation?: number;
  opacity?: number;
  fogDensity?: number;
  lodDebug?: boolean;
  baseDpr?: number;
  injectPulse?: number;
  visualTheme?: VisualThemeId;
  galaxiaEstelar?: boolean;
  hdrExposure?: number;
  /** `'peak'` conserva la identidad neón 3C; `'agx'` activa AgX Punchy. */
  toneMapper?: ToneMapperId;
  edgeWidth?: number;
  edgeHierarchy?: number;
  edgeColorVar?: number;
  hdrCoreSoften?: number;
  colorPalette?: ColorPaletteMode;
  coreGradient?: number;
  /** Intensidad de tractografía cúbica (0 = curvas cuadráticas actuales). */
  edgeBundling?: number;
  /** Mezcla de órbitas periféricas de hojas en [0, 1]. */
  leafOrbit?: number;
  /** Aligerado de capilares de hoja en zoom Macro. */
  edgeThinning?: number;
  /** Jerarquía gravitacional de hubs y rim Fresnel holográfico. */
  hubHierarchy?: number;
  /** Intensidad de pulsos sinápticos ambientales en GPU. */
  synapticPulse?: number;
  /** Opacidad de anillos/campos holográficos en Macro. */
  holoRings?: number;
  /** Atenuación atmosférica detrás del plano focal. */
  depthAttenuation?: number;
  /** Bloom selectivo HDR (0 = ruta exacta de Fase 3B). */
  bloom?: number;
  /** Vacío vivo: polvo + nebulosas (0 = apagado). */
  ambientVoid?: number;
  /** Umbral de luma para el bright-pass del bloom. */
  bloomThreshold?: number;
}

export interface TopologySimConfig {
  ka: number;
  kr: number;
  epsR: number;
  kg: number;
  gamma1: number;
  gamma0: number;
  thetaHot: number;
  thetaCold: number;
  ktax: number;
  /** Escala radial de comunidades pequeñas (0.25–1.20). Default 0.58: cáscara intersticial. */
  smallClusterRadialScale: number;
  /** Cohesión isotrópica extra de comunidades pequeñas (0.50–2.60). Default 1.55. */
  smallClusterCohesion: number;
  kAnchor: number;
  maxDisp: number;
  maxTicksGenesis: number;
  maxTicksIncremental: number;
  layoutMode?: LayoutMode;
}

export interface AuditReport {
  modularityQ: number;
  spearmanRho: number;
  recallAt10: number;
  hubSeparation: number;
  computeMs: number;
}

export interface RoiBridgeDiagnostic {
  selectedClusterCount: number;
  bridgeEdgeCount: number;
  bridgeNodeCount: number;
  isStructuralGap: boolean;
}

export interface PathfinderResult {
  found: boolean;
  nodes: number[];
  edgeDirections: Map<number, 4 | 5>;
  hops: number;
}

export interface NodeConnectionItem {
  neighborIndex: number;
  edgeIndex: number;
  weight: number;
  direction: 1 | 2 | 3; // 1=saliente, 2=entrante, 3=bidireccional
}

export interface LayoutSnapshot {
  schemaVersion: number;
  datasetId: string;
  updatedAt: number;
  nodeIds: string[];
  pinnedNodeIds: string[];
  clusterIds: string[];
  positionsBase64: string;
  clusterCentroidsBase64: string;
}

export interface EngineMetrics {
  backend: RenderBackendType;
  simulationState: SimulationState;
  simulationEnergy: number;
  fps: number;
  frameTimeMs: number;
  drawCalls: number;
  totalNodes: number;
  visibleNodes: number;
  totalEdges: number;
  visibleEdges: number;
}

export interface OpenNoteOptions {
  openInNewLeaf?: boolean;
}

export interface NodeContextMenuPayload {
  node: GraphNode;
  clientX: number;
  clientY: number;
}

export interface GraphHostCallbacks {
  onOpenNote?: (node: GraphNode, options?: OpenNoteOptions) => void;
  onSelectNode?: (node: GraphNode | null) => void;
  onHoverNode?: (node: GraphNode | null) => void;
  onPinNodeChange?: (node: GraphNode, pinned: boolean) => void;
  onOpenNodeMenu?: (payload: NodeContextMenuPayload) => void;
  onPersistLayout?: (snapshot: LayoutSnapshot) => void | Promise<void>;
  onRequestLayout?: (datasetId: string) => LayoutSnapshot | null | Promise<LayoutSnapshot | null>;
  onBackendReady?: (backend: RenderBackendType) => void;
  onMetrics?: (metrics: EngineMetrics) => void;
  onAuditReport?: (report: AuditReport) => void;
  onCommunitiesReady?: (clusterCount: number, modularityQ: number) => void;
  onError?: (error: Error, context: string) => void;
}

export interface ConnectomeEngineOptions {
  container: HTMLElement;
  canvas?: HTMLCanvasElement;
  labelCanvas?: HTMLCanvasElement;
  callbacks?: GraphHostCallbacks;
  theme?: Partial<GraphThemeConfig>;
  filters?: Partial<GraphFilterState>;
  initialCamera?: Partial<CameraState>;
  preferredBackend?: RenderBackendPreference;
  /** Margen táctil izquierdo; solo Obsidian iOS debe pasar ~20. Fuera de iOS queda 0. */
  iosLeftEdgeGuardPx?: number;
}

export interface IRendererBackend {
  readonly kind: RenderBackendType;
  initialize(canvas: HTMLCanvasElement, theme: GraphThemeConfig): Promise<void>;
  uploadDataset(dataset: GraphDataset): void;
  syncDynamicBuffers(buffers: GraphSimulationBuffers): void;
  syncControlPoints?(buffers: GraphSimulationBuffers): void;
  syncFocusAndFlags?(buffers: GraphSimulationBuffers): void;
  renderFrame(camera: CameraState, filters: GraphFilterState, theme: GraphThemeConfig, timeSec: number): void;
  resize(widthCss: number, heightCss: number, dpr: number): void;
  dispose(): void;
}

export interface ISimulationDriver {
  readonly state: SimulationState;
  readonly energy: number;
  load(dataset: GraphDataset): void;
  start(): void;
  pause(): void;
  reheat(energy?: number): void;
  resetToChaos?(seed?: number): void;
  updateIncremental?(
    dataset: GraphDataset,
    modifiedNodeIndices: Uint32Array,
    newNodeStartIndex: number,
  ): void;
  setPinned(nodeIndex: number, pinned: boolean, position?: Vec3Tuple): void;
  updateConfig?(patch: Partial<TopologySimConfig>): void;
  /** Reaplica órbitas de hojas y/o bundling cúbico sobre el layout asentado. */
  setLayoutVisuals?(patch: { leafOrbit?: number; edgeBundling?: number }): void;
  runAudit?(): void;
  dispose(): void;
}

export const DEFAULT_TOPOLOGY_CONFIG: TopologySimConfig = {
  ka: 0.80,
  kr: 60.0,
  epsR: 1.8,
  kg: 0.24,
  gamma1: 2.00,
  gamma0: 2.25,
  thetaHot: 1.00,
  thetaCold: 1.35,
  ktax: 0.030,
  smallClusterRadialScale: 0.58,
  smallClusterCohesion: 1.55,
  kAnchor: 0.45,
  maxDisp: 8.0,
  maxTicksGenesis: 320,
  maxTicksIncremental: 80,
  layoutMode: 'organic',
};

export const DEFAULT_CAMERA_STATE: CameraState = {
  position: [0, 0, 260],
  target: [0, 0, 0],
  up: [0, 1, 0],
  fovDeg: 52,
  near: 0.08,
  far: 3500,
  zoom: 1,
};

export const DEFAULT_FILTER_STATE: GraphFilterState = {
  minEdgeWeight: 0.00,
  enabledClusterIds: null,
  focusMode: 'global',
  focusNodeIndex: null,
  focusHops: 1,
  focusSphereRadius: 72,
  searchQuery: '',
  hideOrphans: false,
  showLabels: true,
  maxVisibleLabels: 30,
  showSynapticPulses: true,
  lensMode: 'topics',
  enabledClasses: null,
  enabledPredicates: null,
  roiMode: false,
  roiClusterIndices: [],
  radarMode: false,
  pathNodeIndices: [],
  edgeBudget: 1.00,
};

export const DEFAULT_THEME_CONFIG: GraphThemeConfig = {
  backgroundColorHex: '#000000',
  useAdditiveBlending: true,
  edgeCurvature: 1.40,
  globalOpacityRange: [0.06, 0.30],
  focusOpacityRange: [0.86, 1.0],
  nodeSizeRange: [0.68, 3.8],
  breathingAmplitude: 0.24,
  breathingFrequencyHz: 0.12,
  synapticPulseSpeed: 0.55,
  synapticPulseIntensity: 1.15,
  labelMaxDistance: 260,
  sphereStyle: 1,
  nodeSizeScale: 1.0,
  hubScale: 1.0,
  restBrightness: 1.00,
  colorSaturation: 1.80,
  opacity: 1.00,
  fogDensity: 0.49,
  lodDebug: false,
  baseDpr: 2.0,
  injectPulse: 0.0,
  visualTheme: 'cosmic',
  galaxiaEstelar: false,
  hdrExposure: 1.08,
  toneMapper: 'peak',
  edgeWidth: 1.18,
  edgeHierarchy: 0.72,
  edgeColorVar: 0.55,
  hdrCoreSoften: 1.05,
  colorPalette: 'cosmic',
  coreGradient: 0.78,
  edgeBundling: 0.90,
  leafOrbit: 0.00,
  edgeThinning: 1.00,
  hubHierarchy: 0.60,
  synapticPulse: 0.45,
  holoRings: 0.50,
  depthAttenuation: 0.45,
  bloom: 0.40,
  bloomThreshold: 0.85,
  ambientVoid: 0.38,
  defaultClusterPalette: [
    '#D91E36',
    '#1D56E8',
    '#E07800',
    '#009E73',
    '#7A28E6',
    '#008FA8',
    '#C43E1C',
    '#D4A00A',
  ],
};
