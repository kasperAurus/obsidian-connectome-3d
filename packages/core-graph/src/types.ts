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

export type LensMode = 'topics' | 'recency' | 'bridges' | 'density';

/** 0=Vidrio MatCap, 1=Luz, 2=Blanco, 3=Anillo, 4=Mate, 5=Agujero Negro, 6=Estelar (difracción) */
export type SphereStyle = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export type ColorPaletteMode = 'cosmic' | 'metallic' | 'stellar' | 'oklch';

export type LayoutMode = 'organic' | 'galactic';

export type TagNodeMode = 'off' | 'classic' | 'selective';

export type NoteClassType =
  | 'moc'
  | 'concept'
  | 'entity'
  | 'project'
  | 'synthesis'
  | 'personal_note'
  | 'source_chat'
  | 'tag'
  | 'future_concept'
  | 'other';

/** Predicados semánticos tipados para aristas 3D (`buffers.edgeRelationType`). */
export const EdgeRelationType = {
  GENERAL: 0,
  PARENT: 1,
  CONCEPTS: 2,
  ENTITIES: 3,
  SOURCES: 4,
  CONTINUES: 5,
  RELATED: 6,
  CONTRADICTS: 7,
  TAG: 8,
  PROJECT: 9,
} as const;

export type EdgeRelationTypeValue = (typeof EdgeRelationType)[keyof typeof EdgeRelationType];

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
  noteClass?: NoteClassType;
  domain?: string;
  tags?: string[];
  degree: number;
  isPinned?: boolean;
  isHub?: boolean;
  isBridge?: boolean;
  isFuture?: boolean;
  recency?: number;
  infoDensity?: number;
  bridgeScore?: number;
}

/** Metadatos fríos de una arista (los extremos en runtime viven en Uint32Array). */
export interface GraphEdge {
  index: number;
  sourceIndex: number;
  targetIndex: number;
  weight: number;
  kindFlags: number;
  relationType?: EdgeRelationTypeValue;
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

  // Atributos analíticos y físicos v4/v5 (0..1 salvo masses)
  nodeMasses: Float32Array;
  nodeRecency: Float32Array;
  nodeBridgeScore: Float32Array;
  nodeInfoDensity: Float32Array;
  nodeFocusState: Float32Array;
  nodeTemperatures: Float32Array;

  edgeSources: Uint32Array;
  edgeTargets: Uint32Array;
  edgeWeights: Float32Array;
  edgeKindFlags: Uint8Array;
  edgeRelationType: Uint8Array;
  edgeControlPoints: Float32Array;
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
  generatedAt: number;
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
  roiMode?: boolean;
  roiClusterIndices?: number[];
  radarMode?: boolean;
  pathNodeIndices?: number[];
  pathEdgeDirections?: Map<number, 4 | 5>;
  edgeBudget?: number;
  hiddenClasses?: NoteClassType[];
  relationFilter?: EdgeRelationTypeValue | 'all';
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
  edgeWidth?: number;
  edgeHierarchy?: number;
  edgeColorVar?: number;
  hdrCoreSoften?: number;
  colorPalette?: ColorPaletteMode;
  coreGradient?: number;
  lodDebug?: boolean;
  baseDpr?: number;
  injectPulse?: number;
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
}

export interface IRendererBackend {
  readonly kind: RenderBackendType;
  initialize(canvas: HTMLCanvasElement, theme: GraphThemeConfig): Promise<void>;
  uploadDataset(dataset: GraphDataset): void;
  syncDynamicBuffers(buffers: GraphSimulationBuffers): void;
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
  runAudit?(): void;
  dispose(): void;
}

export const DEFAULT_TOPOLOGY_CONFIG: TopologySimConfig = {
  ka: 0.60,
  kr: 30.0,
  epsR: 1.8,
  kg: 0.24,
  gamma1: 1.25,
  gamma0: 2.25,
  thetaHot: 1.00,
  thetaCold: 0.80,
  ktax: 0.014,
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
  minEdgeWeight: 0.28,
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
  roiMode: false,
  roiClusterIndices: [],
  radarMode: false,
  pathNodeIndices: [],
  edgeBudget: 0.90,
  hiddenClasses: [],
  relationFilter: 'all',
};

export const DEFAULT_THEME_CONFIG: GraphThemeConfig = {
  backgroundColorHex: '#000000',
  useAdditiveBlending: true,
  edgeCurvature: 1.05,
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
  restBrightness: 0.38,
  colorSaturation: 1.18,
  opacity: 0.88,
  fogDensity: 0.42,
  edgeWidth: 0.72,
  edgeHierarchy: 0.72,
  edgeColorVar: 0.55,
  hdrCoreSoften: 1.05,
  colorPalette: 'cosmic',
  coreGradient: 0.78,
  lodDebug: false,
  baseDpr: 2.0,
  injectPulse: 0.0,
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

/** Paleta Cósmica Profunda (cero pastel: pigmentos joya/nebulosa de alta croma y baja luminosidad). */
export const COSMIC_PALETTE_HEX: readonly string[] = [
  '#D91E36', // Rubí carmesí profundo
  '#1D56E8', // Cobalto cósmico
  '#E07800', // Ámbar solar intenso
  '#009E73', // Esmeralda abisal
  '#7A28E6', // Amatista imperial
  '#008FA8', // Cian oceánico oscuro
  '#C43E1C', // Cobre incandescente
  '#D4A00A', // Oro viejo
  '#A8185B', // Granate borgoña
  '#2B3DD4', // Índigo estelar
  '#168A4A', // Jade profundo
  '#B85A18', // Terracota cósmica
  '#5C24C2', // Púrpura nebulosa
  '#0F766E', // Petróleo bioluminiscente
  '#991B1B', // Escarlata oscuro
];

/** Paleta Metálica (aleaciones anodizadas, oro bruñido, cobre fundido, titanio y bronce — cero pastel). */
export const METALLIC_PALETTE_HEX: readonly string[] = [
  '#D49B2A', // Oro bruñido
  '#2B62B8', // Acero cobalto anodizado
  '#C4452B', // Cobre fundido
  '#1B8E78', // Bronce verdigris
  '#8C9EB5', // Platino / titanio frío
  '#B0223A', // Carmín metálico
  '#6B42C2', // Cromo amatista
  '#B87820', // Latón antiguo
  '#287E9C', // Acero turquesa
  '#9E3254', // Níquel granate
  '#4E6E8E', // Plomo zafiro
  '#C28538', // Electro / bronce claro
  '#3E8058', // Jade metálico
  '#7858A8', // Iridio violeta
  '#8A4A28', // Bronce oscuro
];

/**
 * Paleta Estelar Galáctica (espectro astrofísico HR inspirado en Recencia):
 * núcleo/bulbo en marfil incandescente y oro solar → brazos medios en cian hielo y cerúleo →
 * brazos exteriores y halo en zafiro profundo e índigo galáctico (cero verde neón ni rosa pastel).
 */
export const STELLAR_PALETTE_HEX: readonly string[] = [
  '#FDE68A', // Bulbo · Marfil incandescente (Recencia hot)
  '#F59E0B', // Núcleo interno · Ámbar solar (Recencia warm)
  '#38BDF8', // Brazo joven · Cian hielo estelar (Recencia mid)
  '#E07818', // Cúmulo cálido · Cobre solar
  '#0EA5E9', // Brazo ionizado · Azul cerúleo
  '#2563EB', // Brazo medio · Zafiro galáctico
  '#FBBF24', // Estrella G · Oro brillante
  '#1D4ED8', // Brazo exterior · Azul abisal
  '#60A5FA', // Estrella A · Azul estelar pálido
  '#D97706', // Estrella K · Ocre incandescente
  '#3B38B8', // Halo exterior · Índigo profundo (Recencia cold)
  '#0284C7', // Corriente · Cian oceánico
  '#4F46E5', // Polvo cósmico · Zafiro violáceo
  '#B45309', // Gigante K/M · Ámbar oscuro
  '#93C5FD', // Bruma estelar · Hielo astral
];
