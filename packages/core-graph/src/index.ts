export * from './types';
export * from './ontology';
export {
  buildUndirectedNeighborSets,
  cocitationScore,
  cosineSimilarity,
} from './cocitation';
export {
  packNewNodesAtEnd,
  computeNewNodeStartIndex,
} from './incremental';
export {
  allocateSimulationBuffers,
  hexToRgbNormalized,
  rgbNormalizedToHex,
} from './buffers';
export { ConnectomeEngine, filterPatchNeedsFocusRecompute } from './engine';

// Álgebra matricial 4x4 (Zero-GC)
export {
  mat4Create,
  mat4Perspective,
  mat4LookAt,
  mat4Multiply,
  projectWorldToScreen,
} from './math/mat4';

// Motor topológico v5 (Leiden + OKLCH + LinLog + Barnes-Hut 3D + HEB + Auditoría + Worker Driver)
export type {
  WorkerInboundMsg,
  WorkerOutboundMsg,
  WorkerFactory,
} from './simulation/protocol';
export {
  DEFAULT_WEIGHT_PARAMS,
  computeCompositeEdgeWeight,
  sparsifyCompositeEdges,
  buildCsrAndMasses,
  computeBridgeScores,
  computeParticipationAndEntropy,
  type CompositeWeightParams,
  type RawPairSignal,
  type SparsifiedEdge,
  type RealAndFullCsr,
} from './simulation/weights';
export {
  DEFAULT_SIM_SEED,
  createDeterministicRng,
  fillDeterministicSpherePositions,
  runLeidenSingleLevel,
  runHierarchicalLeiden,
  runRecursiveLeidenSplit,
  type LeidenLevelResult,
  type HierarchicalLeidenResult,
  type RecursiveLeidenSplitOptions,
  type RecursiveLeidenSplitResult,
} from './simulation/leiden';
export { oklchToSrgb, computeOklchPalette } from './simulation/oklch';
export {
  srgbChannelToLinear,
  linearChannelToSrgb,
  srgbToLinearRgb,
  linearToSrgbRgb,
  linearizeSrgbBuffer,
  hexToSrgbRgb,
  hexToLinearRgb,
  linearSrgbToOklab,
  oklabToLinearSrgb,
  srgbToOklab,
  oklabToSrgb,
  oklabToOklch,
  oklchToOklab,
  shortestHueDeltaDeg,
  mixOklchShortestArc,
  mixSrgbViaOklch,
  fillClusterOklabFromLinear,
  resolveHdrGain,
  resolveToneMapper,
  toneMapperUniform,
  agxPunchyToneMap,
  interleavedGradientNoise,
  tpdfIgnDither,
  resolveFramebufferClearColor,
  DEFAULT_HDR_EXPOSURE,
  LEGACY_HDR_GAIN,
  type ToneMapperId,
  type OklabTuple,
  type OklchTuple,
} from './visual/color';
export { FlatOctreePool } from './simulation/octree';
export {
  updateClusterCentroids,
  computeHierarchicalEdgeBundling,
  dampCubicControlPoints,
  reparameterizeCubicArcLength,
  deterministicCentroidNormal,
  evalCubicBezier,
  evalQuadraticMid,
  type CentroidUpdateResult,
  type HierarchicalBundlingOptions,
} from './simulation/heb';
export {
  applyLeafOrbits,
  computeRealDegrees,
  isLeafNode,
  meanLeafAngularSpread,
  type LeafOrbitInput,
  type LeafOrbitResult,
} from './simulation/leaf-orbits';
export {
  computeLayoutBoundingRadius,
  computeOrbitalShellRadius,
  computeOrbitalZoneTargets,
  expectedCommunityRadius,
  classifySmallCommunityWeight,
  fillSmallCommunityWeights,
  stepLinLogPhysics,
  type LinLogSimulationState,
  type StepPhysicsResult,
} from './simulation/linlog';
export { runTopologicalAudit, type AuditInput } from './simulation/audit';
export { applyPeripheralComponentPull } from './simulation/islands';
export {
  BarnesHutWorkerDriver,
  type BarnesHutDriverCallbacks,
  type BarnesHutDriverOptions,
} from './simulation/driver';
export {
  FallbackMainThreadDriver,
  type FallbackDriverOptions,
} from './simulation/fallback-driver';

// Renderer WebGL2 + MatCap + Shaders + Etiquetas 2D
export { buildMatCapAtlasCanvas, renderMatCapPreview } from './renderer/matcap';
export {
  EDGE_BEZIER_SEGMENTS,
  EDGE_BEZIER_VERTS,
  EDGE_BEZIER_SEGMENTS_MACRO,
  EDGE_BEZIER_VERTS_MACRO,
  EDGE_BEZIER_SEGMENTS_LONG,
  EDGE_BEZIER_VERTS_LONG,
  EDGE_VERTEX_SHADER,
  EDGE_FRAGMENT_SHADER,
  POINTS_VERTEX_SHADER,
  POINTS_FRAGMENT_SHADER,
  HUB_VERTEX_SHADER,
  HUB_FRAGMENT_SHADER,
  WIRE_VERTEX_SHADER,
  WIRE_FRAGMENT_SHADER,
  TONEMAP_VERTEX_SHADER,
  TONEMAP_FRAGMENT_SHADER,
  RING_VERTEX_SHADER,
  RING_FRAGMENT_SHADER,
  BLOOM_BRIGHT_FRAGMENT_SHADER,
  BLOOM_BLUR_FRAGMENT_SHADER,
  BLOOM_KARIS_FRAGMENT_SHADER,
  BLOOM_KAWASE_DOWN_FRAGMENT_SHADER,
  BLOOM_KAWASE_UP_FRAGMENT_SHADER,
} from './renderer/shaders';
export { WebGL2RendererBackend } from './renderer/webgl2-backend';
export {
  computeEdgeDrawOrder,
  copyEdgeP0P1,
  edgeDrawPriority,
  extractFrustumPlanes,
  fillDegreesForPriority,
  isLeafEdge,
  macroMinEdgeWeight,
  shouldDiscardMacroEdge,
  visiblePriorityPrefix,
  bundleDensityFactor,
  computeBundleDensityFactors,
  computeHubHopDistances,
  packEdgeHopAttrib,
  fillEdgeHopAttribs,
  geometricLodSegments,
  MACRO_CAM_DIST,
  MACRO_THIN_FAR,
  LEAF_EDGE_META_BIT,
  HUB_HOP_CAP,
  HUB_HOP_UNREACHED,
  type EdgePriorityInput,
  type ThinningQuery,
} from './renderer/edge-priority';
export {
  AMBIENT_DUST_COUNT,
  AMBIENT_DUST_MAX,
  AMBIENT_NEBULA_MAX,
  DEFAULT_AMBIENT_VOID,
  buildAmbientDust,
  buildAmbientNebulae,
  packNebulaInstances,
  AMBIENT_DUST_VERTEX_SHADER,
  AMBIENT_DUST_FRAGMENT_SHADER,
  AMBIENT_NEBULA_VERTEX_SHADER,
  AMBIENT_NEBULA_FRAGMENT_SHADER,
  type AmbientDustBuffers,
  type AmbientNebula,
} from './renderer/ambient';
export {
  EdgeRelType,
  predicateToRelType,
  relTypeForEdge,
  fillEdgeRelTypes,
  syncDatasetEdgeRelTypes,
  packEdgeMetaW,
  unpackEdgeMetaW,
  resolveEdgeRelType,
  type EdgeRelTypeId,
} from './renderer/reltype';
export {
  ribbonCoreMask,
  ribbonEnergyCompensation,
  stableRibbonPerp,
} from './renderer/ribbon-aa';
export {
  SemanticLabelOverlay,
  SpatialHashGrid,
  LABEL_ORBIT_SLOTS,
  relativeLuminanceSrgb,
  apcaContrast,
  pickLabelInk,
  pickOrbitalSlot,
  type SemanticZoomTier,
  type PlacedRect,
  type LabelInk,
  type SlotPick,
} from './renderer/labels2d';

export {
  reinhardToneMap,
  acesToneMap,
  clampAdditiveEnergy,
  lerpRgb,
  sampleCoreToThreadGradient,
  isNonPastelRgb,
  bloomSoftKneeWeight,
  composeBloomedHdr,
  tonemapPeak,
  depthAttenuationT,
  depthBrightnessFactor,
} from './visual/hdr';
export {
  getVisualPalette,
  getColorPalette,
  applyVisualPalette,
  applyColorPalette,
  getBlackHoleThemeConfig,
  visualThemeIndex,
  resolveEffectivePaletteMode,
  resolveNoPastel,
  resolveHoloBackground,
  resolveThemePalette,
  HOLO_NEURONAL_PALETTE,
  SINAPSIS_BIO_PALETTE,
  HOLO_GOLD_ACCENT,
  type BlackHoleThemeConfig,
} from './visual/palettes';
export {
  hubCentrality,
  hubWeight,
  holoRingOpacity,
  resolveClusterRingRadius,
  computeMeanNodeCentroidDistance,
  phase3cUniformValues,
  fillHoloRingVertices,
  HOLO_RING_SEGMENTS,
  HOLO_RING_MAX_CLUSTERS,
  HOLO_RING_VERTEX_STRIDE,
  HOLO_RING_MAX_VERTS,
  type Phase3cUniformValues,
} from './visual/holo-rings';
export {
  createValueCoalescer,
  type ValueCoalescer,
  type ValueCoalescerOptions,
} from './interaction/slider-coalescer';
export {
  applyGalaxiaEstelarLayout,
  computeGalaxySemanticFidelity,
  getDisplayPositions,
  getDisplayControlPoints,
  getDisplayControlPoints2,
  type GalaxyLayoutInput,
  type GalaxyFidelityInput,
} from './visual/galaxy';

// Interacción: cámara interna, picking, pathfinder CSR, lentes, ROI, búsqueda y migas de pan
export {
  InternalOrbitController,
  normalizeWheelDelta,
  panWorldPerPixel,
  worldPointOnTargetPlane,
  layoutScaleFromRadius,
  REFERENCE_LAYOUT_RADIUS,
  DOLLY_THROUGH_RADIUS,
  DEFAULT_FLY_TO_DIST,
  type OrbitControllerCallbacks,
  type OrbitControllerOptions,
} from './interaction/camera';
export {
  pickNodeAtScreen,
  shaderPointDiameterPx,
  shaderHubRadiusPx,
  PICK_TOLERANCE_MOUSE_PX,
  PICK_TOLERANCE_TOUCH_PX,
  type PickNodeOptions,
} from './interaction/picking';
export {
  ensureDatasetCsr,
  findShortestPathCSR,
  getNodeConnections,
} from './interaction/pathfinder';
export {
  computeFocusAndLensMasks,
  searchNodes,
  BreadcrumbTrail,
} from './interaction/lenses';

// Fase 3A: etiquetas semánticas TF-IDF y encuadre con márgenes seguros
export {
  computeSemanticClusterLabels,
  restoreSpanishAccents,
  foldDiacritics,
  SPANISH_ACCENT_MAP,
  type ClusterLabelNode,
  type SemanticClusterLabelOptions,
} from './simulation/semantic-labels';
export { labelLeidenClusters, deriveSemanticClusterLabel } from './simulation/weights';
export {
  computeSafeFrame,
  pointsInsideSafeRect,
  orbitBasis,
  DEFAULT_SAFE_FRAME_MARGINS,
  type SafeFrameInput,
  type SafeFrameResult,
  type SafeFrameMargins,
} from './interaction/framing';
