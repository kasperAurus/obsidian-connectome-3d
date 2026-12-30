import { mat4Create, mat4LookAt, mat4Multiply, mat4Perspective } from '../math/mat4';
import {
  AuxNodeFlag,
  NodeFlag,
  type CameraState,
  type GraphDataset,
  type GraphFilterState,
  type GraphSimulationBuffers,
  type GraphThemeConfig,
  type IRendererBackend,
  type LensMode,
  type RenderBackendType,
} from '../types';
import { buildMatCapAtlasCanvas } from './matcap';
import {
  EDGE_BEZIER_VERTS,
  EDGE_BEZIER_VERTS_MACRO,
  EDGE_BEZIER_VERTS_LONG,
  BLOOM_BLUR_FRAGMENT_SHADER,
  BLOOM_BRIGHT_FRAGMENT_SHADER,
  BLOOM_KARIS_FRAGMENT_SHADER,
  BLOOM_KAWASE_DOWN_FRAGMENT_SHADER,
  BLOOM_KAWASE_UP_FRAGMENT_SHADER,
  EDGE_FRAGMENT_SHADER,
  EDGE_VERTEX_SHADER,
  HUB_FRAGMENT_SHADER,
  HUB_VERTEX_SHADER,
  POINTS_FRAGMENT_SHADER,
  POINTS_VERTEX_SHADER,
  RING_FRAGMENT_SHADER,
  RING_VERTEX_SHADER,
  TONEMAP_FRAGMENT_SHADER,
  TONEMAP_VERTEX_SHADER,
  WIRE_FRAGMENT_SHADER,
  WIRE_VERTEX_SHADER,
} from './shaders';
import { getDisplayControlPoints, getDisplayControlPoints2, getDisplayPositions } from '../visual/galaxy';
import {
  applyColorPalette,
  applyVisualPalette,
  resolveEffectivePaletteMode,
  resolveHoloBackground,
  resolveNoPastel,
} from '../visual/palettes';
import {
  fillClusterOklabFromLinear,
  linearizeSrgbBuffer,
  resolveFramebufferClearColor,
  resolveHdrGain,
  resolveToneMapper,
  toneMapperUniform,
} from '../visual/color';
import { packEdgeMetaW, resolveEdgeRelType, syncDatasetEdgeRelTypes } from './reltype';
import {
  computeMeanNodeCentroidDistance,
  fillHoloRingVertices,
  HOLO_RING_MAX_VERTS,
  HOLO_RING_VERTEX_STRIDE,
  phase3cUniformValues,
  resolveClusterRingRadius,
} from '../visual/holo-rings';
import { ensureDatasetCsr } from '../interaction/pathfinder';
import {
  computeBundleDensityFactors,
  computeEdgeDrawOrder,
  computeHubHopDistances,
  copyEdgeP0P1,
  extractFrustumPlanes,
  fillDegreesForPriority,
  fillEdgeHopAttribs,
  geometricLodSegments,
  isLeafEdge,
  LEAF_EDGE_META_BIT,
  MACRO_CAM_DIST,
  visiblePriorityPrefix,
} from './edge-priority';
import {
  AMBIENT_DUST_FRAGMENT_SHADER,
  AMBIENT_DUST_VERTEX_SHADER,
  AMBIENT_NEBULA_FRAGMENT_SHADER,
  AMBIENT_NEBULA_VERTEX_SHADER,
  AMBIENT_NEBULA_MAX,
  DEFAULT_AMBIENT_VOID,
  buildAmbientDust,
  buildAmbientNebulae,
  packNebulaInstances,
  type AmbientNebula,
} from './ambient';
import { computeParticipationAndEntropy } from '../simulation/weights';

const LENS_INDEX: Record<LensMode, number> = {
  topics: 0,
  recency: 1,
  bridges: 2,
  density: 3,
  classes: 4,
};

const CLASS_RGB: ReadonlyArray<readonly [number, number, number]> = [
  [0.980, 0.800, 0.082],
  [0.220, 0.741, 0.973],
  [0.659, 0.333, 0.969],
  [0.976, 0.451, 0.086],
  [0.176, 0.831, 0.749],
  [0.957, 0.247, 0.369],
  [0.580, 0.639, 0.722],
  [0.450, 0.450, 0.450],
];

interface UniformMap {
  [name: string]: WebGLUniformLocation | null;
}

/**
 * Backend WebGL2 instanciado (≤ 4 draw calls por frame, Zero-GC, resiliente a webglcontextlost).
 * - Draw call 1: Fibras Bézier cuadráticas instanciadas (`gl.LINE_STRIP`)
 * - Draw call 2: Nodos bulk (`gl.POINTS` con 3 capas LOD + MatCap 2×2)
 * - Draw call 3: Hubs / recién inyectados (`gl.TRIANGLE_STRIP` instanciado con depthWrite)
 * - Draw call 4 (opcional): Esfera wireframe de foco espacial
 */
export class WebGL2RendererBackend implements IRendererBackend {
  public readonly kind: RenderBackendType = 'webgl2';

  private canvas: HTMLCanvasElement | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private matcapCanvas: HTMLCanvasElement | null = null;
  private matcapTex: WebGLTexture | null = null;

  private progEdge: WebGLProgram | null = null;
  private progPts: WebGLProgram | null = null;
  private progHub: WebGLProgram | null = null;
  private progWire: WebGLProgram | null = null;
  private progTone: WebGLProgram | null = null;
  private progRing: WebGLProgram | null = null;
  private progBloomBright: WebGLProgram | null = null;
  private progBloomBlur: WebGLProgram | null = null;
  private progBloomKaris: WebGLProgram | null = null;
  private progBloomDown: WebGLProgram | null = null;
  private progBloomUp: WebGLProgram | null = null;
  private progDust: WebGLProgram | null = null;
  private progNebula: WebGLProgram | null = null;

  private uEdge: UniformMap = {};
  private uPts: UniformMap = {};
  private uHub: UniformMap = {};
  private uWire: UniformMap = {};
  private uTone: UniformMap = {};
  private uRing: UniformMap = {};
  private uBloomBright: UniformMap = {};
  private uBloomBlur: UniformMap = {};
  private uBloomKaris: UniformMap = {};
  private uBloomDown: UniformMap = {};
  private uBloomUp: UniformMap = {};
  private uDust: UniformMap = {};
  private uNebula: UniformMap = {};

  private vaoEdge: WebGLVertexArrayObject | null = null;
  private vaoEdgeMacro: WebGLVertexArrayObject | null = null;
  private vaoEdgeLong: WebGLVertexArrayObject | null = null;
  private vaoPts: WebGLVertexArrayObject | null = null;
  private vaoHub: WebGLVertexArrayObject | null = null;
  private vaoWire: WebGLVertexArrayObject | null = null;
  private vaoTone: WebGLVertexArrayObject | null = null;
  private vaoRing: WebGLVertexArrayObject | null = null;
  private vaoBloom: WebGLVertexArrayObject | null = null;
  private vaoDust: WebGLVertexArrayObject | null = null;
  private vaoNebula: WebGLVertexArrayObject | null = null;
  private bufDustPos: WebGLBuffer | null = null;
  private bufDustPhase: WebGLBuffer | null = null;
  private bufNebulaCorner: WebGLBuffer | null = null;
  private bufNebulaCenter: WebGLBuffer | null = null;
  private bufNebulaColor: WebGLBuffer | null = null;
  private bufNebulaRadius: WebGLBuffer | null = null;
  private dustCount = 0;
  private nebulaCount = 0;
  private readonly nebulaScratch: AmbientNebula[] = [];
  private readonly nebulaCenterArr = new Float32Array(AMBIENT_NEBULA_MAX * 3);
  private readonly nebulaColorArr = new Float32Array(AMBIENT_NEBULA_MAX * 3);
  private readonly nebulaRadiusArr = new Float32Array(AMBIENT_NEBULA_MAX);
  private readonly camRightScratch = new Float32Array(3);
  private readonly camUpScratch = new Float32Array(3);

  private hdrSupported = false;
  private hdrReady = false;
  private hdrWidth = 0;
  private hdrHeight = 0;
  private hdrFbo: WebGLFramebuffer | null = null;
  private hdrTex: WebGLTexture | null = null;
  private hdrDepth: WebGLRenderbuffer | null = null;
  private bloomReady = false;
  private bloomWidth = 0;
  private bloomHeight = 0;
  private bloomFboA: WebGLFramebuffer | null = null;
  private bloomFboB: WebGLFramebuffer | null = null;
  private bloomTexA: WebGLTexture | null = null;
  private bloomTexB: WebGLTexture | null = null;
  private bloomMipFbo: [WebGLFramebuffer | null, WebGLFramebuffer | null, WebGLFramebuffer | null, WebGLFramebuffer | null] = [null, null, null, null];
  private bloomMipTex: [WebGLTexture | null, WebGLTexture | null, WebGLTexture | null, WebGLTexture | null] = [null, null, null, null];
  private bloomUpFbo: [WebGLFramebuffer | null, WebGLFramebuffer | null, WebGLFramebuffer | null] = [null, null, null];
  private bloomUpTex: [WebGLTexture | null, WebGLTexture | null, WebGLTexture | null] = [null, null, null];
  private bloomMipW: number[] = [0, 0, 0, 0];
  private bloomMipH: number[] = [0, 0, 0, 0];

  private bufEdgeT: WebGLBuffer | null = null;
  private bufEdgeTMacro: WebGLBuffer | null = null;
  private bufEdgeTLong: WebGLBuffer | null = null;
  private bufEdgeP0: WebGLBuffer | null = null;
  private bufEdgeP1: WebGLBuffer | null = null;
  private bufEdgePc: WebGLBuffer | null = null;
  private bufEdgePc2: WebGLBuffer | null = null;
  private bufEdgeMeta: WebGLBuffer | null = null;
  private bufEdgeState: WebGLBuffer | null = null;
  private bufEdgeLens: WebGLBuffer | null = null;
  private bufEdgeFiber: WebGLBuffer | null = null;

  private bufPtsPos: WebGLBuffer | null = null;
  private bufPtsMeta: WebGLBuffer | null = null;
  private bufPtsState: WebGLBuffer | null = null;
  private bufPtsPi: WebGLBuffer | null = null;

  private bufHubCorner: WebGLBuffer | null = null;
  private bufHubPos: WebGLBuffer | null = null;
  private bufHubMeta: WebGLBuffer | null = null;
  private bufHubState: WebGLBuffer | null = null;
  private bufHubPi: WebGLBuffer | null = null;

  private bufWire: WebGLBuffer | null = null;
  private wireVertCount = 0;
  private bufRing: WebGLBuffer | null = null;
  private ringVertCount = 0;
  private ringVertArr: Float32Array = new Float32Array(HOLO_RING_MAX_VERTS * HOLO_RING_VERTEX_STRIDE);
  private clusterMeanDist: Float32Array = new Float32Array(16);
  private readonly clusterRadiusUniform = new Float32Array(16);

  private dataset: GraphDataset | null = null;
  private lastLensMode: LensMode = 'topics';
  private hubIndices: Int32Array = new Int32Array(0);

  // Scratch buffers preasignados (Zero-GC en syncDynamicBuffers / renderFrame)
  private edgeP0Arr: Float32Array = new Float32Array(0);
  private edgeP1Arr: Float32Array = new Float32Array(0);
  private edgePcArr: Float32Array = new Float32Array(0);
  private edgePc2Arr: Float32Array = new Float32Array(0);
  private edgeMetaArr: Float32Array = new Float32Array(0);
  private edgeStateArr: Float32Array = new Float32Array(0);
  private edgeLensArr: Float32Array = new Float32Array(0);
  private edgeFiberArr: Float32Array = new Float32Array(0);
  private ptsPiArr: Float32Array = new Float32Array(0);
  private hubPiArr: Float32Array = new Float32Array(0);
  private hubSortedPiArr: Float32Array = new Float32Array(0);
  private edgeDrawOrder: Uint32Array = new Uint32Array(0);
  private edgeLeafFlags: Uint8Array = new Uint8Array(0);
  private nodeDegrees: Uint32Array = new Uint32Array(0);
  private lastPositionsRevision = -1;
  private lastCamTier = -1;
  private lastVisiblePrefix = 0;
  private lastEdgeBudget = -1;
  private lastThinning = -1;
  private lastMinWeight = -1;
  private layoutRadius = 260;
  private readonly frustumPlanes = new Float32Array(24);
  private ptsMetaArr: Float32Array = new Float32Array(0);
  private ptsStateArr: Float32Array = new Float32Array(0);
  private hubPosArr: Float32Array = new Float32Array(0);
  private hubMetaArr: Float32Array = new Float32Array(0);
  private hubStateArr: Float32Array = new Float32Array(0);
  private hubSortedPosArr: Float32Array = new Float32Array(0);
  private hubSortedMetaArr: Float32Array = new Float32Array(0);
  private hubSortedStateArr: Float32Array = new Float32Array(0);
  private hubSortDepth: Float32Array = new Float32Array(0);
  private hubSortOrder: Int32Array = new Int32Array(0);

  private readonly viewMat = mat4Create();
  private readonly projMat = mat4Create();
  private readonly viewProjMat = mat4Create();
  private readonly clusterColorUniform = new Float32Array(16 * 3);
  private readonly clusterOklabUniform = new Float32Array(16 * 3);
  private readonly clusterCentroidUniform = new Float32Array(16 * 3);
  private readonly clusterVisibleUniform = new Float32Array(16);
  private pixelWidth = 1;
  private readonly focusCenterScratch = new Float32Array(3);
  private readonly camPosScratch = new Float32Array(3);
  private readonly camTargetScratch = new Float32Array(3);

  private viewWidthCss = 1;
  private viewHeightCss = 1;
  private pixelHeight = 1;
  private contextLost = false;
  private lastDrawCalls = 0;
  private lastVisibleEdges = 0;

  private readonly handleContextLost = (e: Event): void => {
    e.preventDefault();
    this.contextLost = true;
  };

  private readonly handleContextRestored = (): void => {
    this.contextLost = false;
    this.rebuildGlResources();
    if (this.dataset) {
      this.uploadDataset(this.dataset);
    }
  };

  public getMatCapAtlasCanvas(): HTMLCanvasElement | null {
    return this.matcapCanvas;
  }

  public getViewProjectionMatrix(): Float32Array {
    return this.viewProjMat;
  }

  public getLastDrawCalls(): number {
    return this.lastDrawCalls;
  }

  public getLastVisibleEdges(): number {
    return this.lastVisibleEdges;
  }

  public isContextLost(): boolean {
    return this.contextLost;
  }

  public async initialize(
    canvas: HTMLCanvasElement,
    _theme: GraphThemeConfig,
  ): Promise<void> {
    this.canvas = canvas;
    this.matcapCanvas = buildMatCapAtlasCanvas();

    canvas.addEventListener('webglcontextlost', this.handleContextLost, false);
    canvas.addEventListener('webglcontextrestored', this.handleContextRestored, false);

    this.rebuildGlResources();
  }

  public uploadDataset(dataset: GraphDataset): void {
    this.dataset = dataset;
    syncDatasetEdgeRelTypes(dataset);
    const gl = this.gl;
    if (!gl || this.contextLost) return;

    const b = dataset.buffers;
    const N = b.nodeCount;
    const E = b.edgeCount;

    // Identificar hubs y nodos recién inyectados para la pasada de quads instanciados
    const hubs: number[] = [];
    for (let i = 0; i < N; i++) {
      const fl = b.nodeFlags[i] ?? 0;
      const aux = b.nodeAuxFlags[i] ?? 0;
      if ((fl & NodeFlag.HUB) !== 0 || (aux & AuxNodeFlag.NEWLY_INJECTED) !== 0) {
        hubs.push(i);
      }
    }
    this.hubIndices = new Int32Array(hubs);
    const H = this.hubIndices.length;

    // Preasignar arrays para GPU
    this.edgeP0Arr = new Float32Array(E * 3);
    this.edgeP1Arr = new Float32Array(E * 3);
    this.edgePcArr = new Float32Array(E * 3);
    this.edgePc2Arr = new Float32Array(E * 3);
    this.edgeMetaArr = new Float32Array(E * 4);
    this.edgeStateArr = new Float32Array(E * 4);
    this.edgeLensArr = new Float32Array(E * 4);
    this.edgeFiberArr = new Float32Array(E * 3);
    this.edgeLeafFlags = new Uint8Array(E);
    this.nodeDegrees = new Uint32Array(N);
    this.ensureAnalyticAttributes(dataset);
    this.rebuildEdgeDrawOrder(dataset);
    this.fillPermutedEdgeAttribs(dataset);
    this.lastPositionsRevision = -1;
    this.lastCamTier = -1;
    this.uploadAmbientDust(this.layoutRadius);

    this.bindEdgeVao(gl, this.vaoEdge, this.bufEdgeT, EDGE_BEZIER_VERTS);
    this.bindEdgeVao(gl, this.vaoEdgeMacro, this.bufEdgeTMacro, EDGE_BEZIER_VERTS_MACRO);
    this.bindEdgeVao(gl, this.vaoEdgeLong, this.bufEdgeTLong, EDGE_BEZIER_VERTS_LONG);

    // VAO Nodos bulk (gl.POINTS)
    this.ptsMetaArr = new Float32Array(N * 4);
    this.ptsStateArr = new Float32Array(N * 4);
    this.ptsPiArr = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const i4 = i * 4;
      this.ptsMetaArr[i4] = b.nodeRadii[i]!;
      this.ptsMetaArr[i4 + 1] = this.displayClusterId(b, i);
      this.ptsMetaArr[i4 + 2] = b.nodeWeights[i]!;
      this.ptsMetaArr[i4 + 3] = b.nodeFlags[i]!;

      this.ptsStateArr[i4] = b.nodeFocusState[i] ?? 1.0;
      this.ptsStateArr[i4 + 1] = b.nodeRecency[i] ?? 0.5;
      this.ptsStateArr[i4 + 2] = b.nodeBridgeScore[i] ?? 0;
      this.ptsStateArr[i4 + 3] = b.nodeInfoDensity[i] ?? 0.35;
      this.ptsPiArr[i] = b.nodeParticipationPi?.[i] ?? 0;
    }

    gl.bindVertexArray(this.vaoPts);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufPtsPos);
    gl.bufferData(gl.ARRAY_BUFFER, getDisplayPositions(dataset), gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufPtsMeta);
    gl.bufferData(gl.ARRAY_BUFFER, this.ptsMetaArr, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufPtsState);
    gl.bufferData(gl.ARRAY_BUFFER, this.ptsStateArr, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufPtsPi);
    gl.bufferData(gl.ARRAY_BUFFER, this.ptsPiArr, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, 0, 0);

    // VAO Hubs instanciados (Quads con depthWrite)
    this.hubPosArr = new Float32Array(H * 3);
    this.hubMetaArr = new Float32Array(H * 4);
    this.hubStateArr = new Float32Array(H * 4);
    this.hubPiArr = new Float32Array(H);
    this.hubSortedPosArr = new Float32Array(H * 3);
    this.hubSortedMetaArr = new Float32Array(H * 4);
    this.hubSortedStateArr = new Float32Array(H * 4);
    this.hubSortedPiArr = new Float32Array(H);
    this.hubSortDepth = new Float32Array(H);
    this.hubSortOrder = new Int32Array(H);
    for (let h = 0; h < H; h++) this.hubSortOrder[h] = h;
    for (let h = 0; h < H; h++) {
      const idx = this.hubIndices[h]!;
      const h4 = h * 4;
      this.hubMetaArr[h4] = b.nodeRadii[idx]!;
      this.hubMetaArr[h4 + 1] = this.displayClusterId(b, idx);
      this.hubMetaArr[h4 + 2] = b.nodeAuxFlags[idx] ?? 0;
      this.hubMetaArr[h4 + 3] = b.nodeFlags[idx]!;

      this.hubStateArr[h4] = b.nodeFocusState[idx] ?? 1.0;
      this.hubStateArr[h4 + 1] = b.nodeRecency[idx] ?? 0.5;
      this.hubStateArr[h4 + 2] = b.nodeBridgeScore[idx] ?? 0;
      this.hubStateArr[h4 + 3] = b.nodeInfoDensity[idx] ?? 0.35;
      this.hubPiArr[h] = b.nodeParticipationPi?.[idx] ?? 0;
    }

    gl.bindVertexArray(this.vaoHub);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufHubCorner);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufHubPos);
    gl.bufferData(gl.ARRAY_BUFFER, this.hubPosArr, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(1, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufHubMeta);
    gl.bufferData(gl.ARRAY_BUFFER, this.hubMetaArr, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(2, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufHubState);
    gl.bufferData(gl.ARRAY_BUFFER, this.hubStateArr, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(3, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufHubPi);
    gl.bufferData(gl.ARRAY_BUFFER, this.hubPiArr, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 1, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(4, 1);

    gl.bindVertexArray(null);
    this.clusterMeanDist = computeMeanNodeCentroidDistance(
      N,
      getDisplayPositions(dataset),
      b.nodeClusterIds,
      b.clusterCentroids,
      b.clusterCount,
    );

    this.syncDynamicBuffers(b);
  }

  public syncDynamicBuffers(buffers: GraphSimulationBuffers): void {
    const gl = this.gl;
    if (!gl || this.contextLost) return;

    const E = buffers.edgeCount;
    const pos = this.dataset ? getDisplayPositions(this.dataset) : buffers.nodePositions;

    if (this.edgeP0Arr.length !== E * 3) return;

    const revision = this.dataset?.positionsRevision ?? -1;
    const positionsDirty = revision < 0 || revision !== this.lastPositionsRevision;

    if (positionsDirty) {
      copyEdgeP0P1(
        this.edgeDrawOrder,
        buffers.edgeSources,
        buffers.edgeTargets,
        pos,
        this.edgeP0Arr,
        this.edgeP1Arr,
      );

      for (let h = 0; h < this.hubIndices.length; h++) {
        const idx3 = this.hubIndices[h]! * 3;
        const h3 = h * 3;
        this.hubPosArr[h3] = pos[idx3]!;
        this.hubPosArr[h3 + 1] = pos[idx3 + 1]!;
        this.hubPosArr[h3 + 2] = pos[idx3 + 2]!;
      }

      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufPtsPos);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, pos);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufEdgeP0);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.edgeP0Arr);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufEdgeP1);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.edgeP1Arr);

      if (this.hubIndices.length > 0) {
        gl.bindBuffer(gl.ARRAY_BUFFER, this.bufHubPos);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.hubPosArr);
      }
      this.lastPositionsRevision = revision;
    }

    if (buffers.edgeControlPoints.length === E * 3) {
      this.uploadPermutedControlPoints();
    }
  }

  public syncControlPoints(buffers: GraphSimulationBuffers): void {
    const gl = this.gl;
    if (!gl || this.contextLost) return;
    const E = buffers.edgeCount;
    if (this.edgePcArr.length !== E * 3) return;
    if (buffers.edgeControlPoints.length === E * 3) {
      this.uploadPermutedControlPoints();
    }
  }

  public syncFocusAndFlags(buffers: GraphSimulationBuffers): void {
    const gl = this.gl;
    if (!gl || this.contextLost) return;

    const N = buffers.nodeCount;
    const E = buffers.edgeCount;
    if (this.ptsStateArr.length !== N * 4 || this.edgeStateArr.length !== E * 4) {
      return;
    }

    for (let i = 0; i < N; i++) {
      const i4 = i * 4;
      this.ptsMetaArr[i4] = buffers.nodeRadii[i]!;
      this.ptsMetaArr[i4 + 1] = this.displayClusterId(buffers, i);
      this.ptsMetaArr[i4 + 2] = buffers.nodeWeights[i]!;
      this.ptsMetaArr[i4 + 3] = buffers.nodeFlags[i]!;

      this.ptsStateArr[i4] = buffers.nodeFocusState[i]!;
      this.ptsStateArr[i4 + 1] = buffers.nodeRecency[i]!;
      this.ptsStateArr[i4 + 2] = buffers.nodeBridgeScore[i]!;
      this.ptsStateArr[i4 + 3] = buffers.nodeInfoDensity[i]!;
      this.ptsPiArr[i] = buffers.nodeParticipationPi?.[i] ?? 0;
    }

    for (let i = 0; i < E; i++) {
      const e = this.edgeDrawOrder[i] ?? i;
      const s = buffers.edgeSources[e]!;
      const t = buffers.edgeTargets[e]!;
      const e4 = i * 4;
      this.edgeMetaArr[e4 + 1] = this.displayClusterId(buffers, s);
      this.edgeMetaArr[e4 + 2] = this.displayClusterId(buffers, t);

      this.edgeStateArr[e4] = buffers.edgeFocusState[e * 2]!;
      this.edgeStateArr[e4 + 1] = buffers.edgeFocusState[e * 2 + 1]!;

      this.edgeLensArr[e4] = buffers.nodeBridgeScore[s]!;
      this.edgeLensArr[e4 + 1] = buffers.nodeBridgeScore[t]!;
    }

    for (let h = 0; h < this.hubIndices.length; h++) {
      const idx = this.hubIndices[h]!;
      const h4 = h * 4;
      this.hubMetaArr[h4] = buffers.nodeRadii[idx]!;
      this.hubMetaArr[h4 + 1] = this.displayClusterId(buffers, idx);
      this.hubMetaArr[h4 + 2] = buffers.nodeAuxFlags[idx]!;
      this.hubMetaArr[h4 + 3] = buffers.nodeFlags[idx]!;

      this.hubStateArr[h4] = buffers.nodeFocusState[idx]!;
      this.hubStateArr[h4 + 1] = buffers.nodeRecency[idx]!;
      this.hubStateArr[h4 + 2] = buffers.nodeBridgeScore[idx]!;
      this.hubStateArr[h4 + 3] = buffers.nodeInfoDensity[idx]!;
      this.hubPiArr[h] = buffers.nodeParticipationPi?.[idx] ?? 0;
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufPtsMeta);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.ptsMetaArr);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufPtsState);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.ptsStateArr);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufPtsPi);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.ptsPiArr);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufEdgeMeta);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.edgeMetaArr);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufEdgeState);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.edgeStateArr);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufEdgeLens);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.edgeLensArr);

    if (this.hubIndices.length > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufHubMeta);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.hubMetaArr);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufHubState);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.hubStateArr);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufHubPi);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.hubPiArr);
    }
  }

  public setLayoutRadius(radius: number): void {
    if (Number.isFinite(radius) && radius > 0) {
      this.layoutRadius = radius;
      if (this.dustCount > 0) this.uploadAmbientDust(radius);
    }
  }

  private uploadAmbientDust(layoutRadius: number): void {
    const gl = this.gl;
    if (!gl || !this.vaoDust || !this.bufDustPos || !this.bufDustPhase) return;
    const dust = buildAmbientDust(undefined, layoutRadius);
    this.dustCount = dust.count;
    gl.bindVertexArray(this.vaoDust);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufDustPos);
    gl.bufferData(gl.ARRAY_BUFFER, dust.positions, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufDustPhase);
    gl.bufferData(gl.ARRAY_BUFFER, dust.phases, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
  }

  private drawAmbientPass(
    gl: WebGL2RenderingContext,
    ds: GraphDataset,
    camDist: number,
    ambientAmt: number,
    timeSec: number,
    _linearOutput: number,
  ): number {
    let calls = 0;
    const opacity = Math.max(0, Math.min(1, ambientAmt));
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);

    if (this.progNebula && this.vaoNebula && this.nebulaCount >= 0) {
      if (this.nebulaScratch.length < AMBIENT_NEBULA_MAX) {
        for (let i = this.nebulaScratch.length; i < AMBIENT_NEBULA_MAX; i++) {
          this.nebulaScratch.push({ x: 0, y: 0, z: 0, r: 0, g: 0, b: 0, radius: 1, intensity: 1 });
        }
      }
      this.nebulaCount = buildAmbientNebulae(ds, this.nebulaScratch, this.layoutRadius);
      if (this.nebulaCount > 0) {
        packNebulaInstances(
          this.nebulaScratch,
          this.nebulaCount,
          this.nebulaCenterArr,
          this.nebulaColorArr,
          this.nebulaRadiusArr,
        );
        const m = this.viewMat;
        this.camRightScratch[0] = m[0]!;
        this.camRightScratch[1] = m[4]!;
        this.camRightScratch[2] = m[8]!;
        this.camUpScratch[0] = m[1]!;
        this.camUpScratch[1] = m[5]!;
        this.camUpScratch[2] = m[9]!;
        gl.useProgram(this.progNebula);
        gl.uniformMatrix4fv(this.uNebula.uViewProj!, false, this.viewProjMat);
        gl.uniform3fv(this.uNebula.uCamRight!, this.camRightScratch);
        gl.uniform3fv(this.uNebula.uCamUp!, this.camUpScratch);
        gl.uniform1f(this.uNebula.uOpacity!, opacity * 0.26);
        gl.uniform1f(this.uNebula.uCamDist!, camDist);
        gl.uniform1f(this.uNebula.uLayoutRadius!, this.layoutRadius);
        gl.bindVertexArray(this.vaoNebula);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.bufNebulaCenter);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.nebulaCenterArr.subarray(0, this.nebulaCount * 3));
        gl.bindBuffer(gl.ARRAY_BUFFER, this.bufNebulaColor);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.nebulaColorArr.subarray(0, this.nebulaCount * 3));
        gl.bindBuffer(gl.ARRAY_BUFFER, this.bufNebulaRadius);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.nebulaRadiusArr.subarray(0, this.nebulaCount));
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.nebulaCount);
        calls++;
      }
    }

    if (this.progDust && this.vaoDust && this.dustCount > 0) {
      gl.useProgram(this.progDust);
      gl.uniformMatrix4fv(this.uDust.uViewProj!, false, this.viewProjMat);
      gl.uniform3fv(this.uDust.uCamTarget!, this.camTargetScratch);
      gl.uniform1f(this.uDust.uCamDist!, camDist);
      gl.uniform1f(this.uDust.uLayoutRadius!, this.layoutRadius);
      gl.uniform1f(this.uDust.uTime!, timeSec);
      gl.uniform1f(this.uDust.uPixelScale!, Math.max(1, this.pixelHeight / 800));
      gl.uniform1f(this.uDust.uOpacity!, opacity);
      gl.bindVertexArray(this.vaoDust);
      gl.drawArrays(gl.POINTS, 0, this.dustCount);
      calls++;
    }
    return calls;
  }

  public resize(widthCss: number, heightCss: number, dpr: number): void {
    this.viewWidthCss = Math.max(1, widthCss);
    this.viewHeightCss = Math.max(1, heightCss);
    const gl = this.gl;
    if (!gl || !this.canvas || this.contextLost) return;

    const w = Math.max(1, Math.floor(this.viewWidthCss * dpr));
    const h = Math.max(1, Math.floor(this.viewHeightCss * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.pixelWidth = w;
    this.pixelHeight = h;
    this.ensureHdrTarget(w, h);
    this.ensureBloomTargets(w, h);
    gl.viewport(0, 0, w, h);
  }

  private ensureHdrTarget(w: number, h: number): void {
    const gl = this.gl;
    if (!gl || !this.hdrSupported || this.contextLost) {
      this.hdrReady = false;
      return;
    }
    if (this.hdrReady && this.hdrWidth === w && this.hdrHeight === h) return;

    if (!this.hdrFbo) this.hdrFbo = gl.createFramebuffer();
    if (!this.hdrTex) this.hdrTex = gl.createTexture();
    if (!this.hdrDepth) this.hdrDepth = gl.createRenderbuffer();

    gl.bindTexture(gl.TEXTURE_2D, this.hdrTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    gl.bindRenderbuffer(gl.RENDERBUFFER, this.hdrDepth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.hdrFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.hdrTex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.hdrDepth);

    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);

    if (status === gl.FRAMEBUFFER_COMPLETE) {
      this.hdrReady = true;
      this.hdrWidth = w;
      this.hdrHeight = h;
    } else {
      this.hdrReady = false;
      this.hdrSupported = false;
    }
  }

  private destroyBloomTargets(): void {
    const gl = this.gl;
    if (!gl) return;
    if (this.bloomFboA) gl.deleteFramebuffer(this.bloomFboA);
    if (this.bloomFboB) gl.deleteFramebuffer(this.bloomFboB);
    if (this.bloomTexA) gl.deleteTexture(this.bloomTexA);
    if (this.bloomTexB) gl.deleteTexture(this.bloomTexB);
    for (const fbo of this.bloomMipFbo) if (fbo) gl.deleteFramebuffer(fbo);
    for (const tex of this.bloomMipTex) if (tex) gl.deleteTexture(tex);
    this.bloomMipFbo = [null, null, null, null];
    this.bloomMipTex = [null, null, null, null];
    for (const fbo of this.bloomUpFbo) if (fbo) gl.deleteFramebuffer(fbo);
    for (const tex of this.bloomUpTex) if (tex) gl.deleteTexture(tex);
    this.bloomUpFbo = [null, null, null];
    this.bloomUpTex = [null, null, null];
    this.bloomFboA = null;
    this.bloomFboB = null;
    this.bloomTexA = null;
    this.bloomTexB = null;
    this.bloomReady = false;
    this.bloomWidth = 0;
    this.bloomHeight = 0;
  }

  private createBloomTarget(
    gl: WebGL2RenderingContext,
    w: number,
    h: number,
  ): { tex: WebGLTexture; fbo: WebGLFramebuffer } | null {
    const tex = gl.createTexture();
    const fbo = gl.createFramebuffer();
    if (!tex || !fbo) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    if (!ok) {
      gl.deleteTexture(tex);
      gl.deleteFramebuffer(fbo);
      return null;
    }
    return { tex, fbo };
  }

  private ensureBloomTargets(w: number, h: number): void {
    const gl = this.gl;
    if (!gl || !this.hdrSupported || this.contextLost) {
      this.bloomReady = false;
      return;
    }
    const m0w = Math.max(1, Math.floor(w / 2));
    const m0h = Math.max(1, Math.floor(h / 2));
    if (this.bloomReady && this.bloomWidth === m0w && this.bloomHeight === m0h) return;

    this.destroyBloomTargets();
    let mw = m0w;
    let mh = m0h;
    const mipSizes: Array<[number, number]> = [];
    for (let i = 0; i < 4; i++) {
      const target = this.createBloomTarget(gl, mw, mh);
      if (!target) {
        this.destroyBloomTargets();
        return;
      }
      if (i === 0) {
        this.bloomMipTex[0] = target.tex;
        this.bloomMipFbo[0] = target.fbo;
      } else if (i === 1) {
        this.bloomMipTex[1] = target.tex;
        this.bloomMipFbo[1] = target.fbo;
      } else if (i === 2) {
        this.bloomMipTex[2] = target.tex;
        this.bloomMipFbo[2] = target.fbo;
      } else {
        this.bloomMipTex[3] = target.tex;
        this.bloomMipFbo[3] = target.fbo;
      }
      this.bloomMipW[i] = mw;
      this.bloomMipH[i] = mh;
      mipSizes.push([mw, mh]);
      mw = Math.max(1, Math.floor(mw / 2));
      mh = Math.max(1, Math.floor(mh / 2));
    }
    for (let i = 0; i < 3; i++) {
      const size = mipSizes[i]!;
      const target = this.createBloomTarget(gl, size[0], size[1]);
      if (!target) {
        this.destroyBloomTargets();
        return;
      }
      if (i === 0) {
        this.bloomUpTex[0] = target.tex;
        this.bloomUpFbo[0] = target.fbo;
      } else if (i === 1) {
        this.bloomUpTex[1] = target.tex;
        this.bloomUpFbo[1] = target.fbo;
      } else {
        this.bloomUpTex[2] = target.tex;
        this.bloomUpFbo[2] = target.fbo;
      }
    }
    this.bloomTexA = this.bloomUpTex[0];
    this.bloomFboA = this.bloomUpFbo[0];
    this.bloomTexB = this.bloomMipTex[0];
    this.bloomFboB = this.bloomMipFbo[0];
    this.bloomReady = true;
    this.bloomWidth = m0w;
    this.bloomHeight = m0h;
  }

  public renderFrame(
    camera: CameraState,
    filters: GraphFilterState,
    theme: GraphThemeConfig,
    timeSec: number,
  ): void {
    const gl = this.gl;
    const ds = this.dataset;
    if (!gl || !ds || this.contextLost) {
      this.lastDrawCalls = 0;
      return;
    }

    const aspect = this.viewWidthCss / Math.max(1, this.viewHeightCss);
    mat4Perspective(
      this.projMat,
      (camera.fovDeg * Math.PI) / 180,
      aspect,
      camera.near,
      camera.far,
    );
    mat4LookAt(
      this.viewMat,
      camera.position[0],
      camera.position[1],
      camera.position[2],
      camera.target[0],
      camera.target[1],
      camera.target[2],
      camera.up[0],
      camera.up[1],
      camera.up[2],
    );
    mat4Multiply(this.viewProjMat, this.projMat, this.viewMat);

    this.camPosScratch[0] = camera.position[0];
    this.camPosScratch[1] = camera.position[1];
    this.camPosScratch[2] = camera.position[2];
    this.camTargetScratch[0] = camera.target[0];
    this.camTargetScratch[1] = camera.target[1];
    this.camTargetScratch[2] = camera.target[2];

    this.populateClusterUniforms(ds, filters, theme);

    const sphereStyle = theme.sphereStyle ?? 1;
    const nodeSizeScale = theme.nodeSizeScale ?? 1.0;
    const hubScale = theme.hubScale ?? 1.0;
    const idleBright = theme.restBrightness ?? 1.00;
    const colorInt = theme.colorSaturation ?? 1.80;
    const opacity = theme.opacity ?? 1.00;
    const fogDensity = theme.fogDensity ?? 0.49;
    const coreGradient = theme.coreGradient ?? 0.78;
    const paletteMode = resolveEffectivePaletteMode(theme);
    const noPastel = resolveNoPastel(paletteMode);
    const phase3c = phase3cUniformValues(theme, filters);
    const holoGold = paletteMode === 'holo-neuronal' ? 1.0 : 0.0;
    const breathAmp = theme.breathingAmplitude;
    const lodDebug = theme.lodDebug ? 1.0 : 0.0;
    const injectPulse = theme.injectPulse ?? 0.0;
    const lensKey = filters.lensMode ?? 'topics';
    if (lensKey !== this.lastLensMode && this.dataset) {
      this.lastLensMode = lensKey;
      this.syncFocusAndFlags(this.dataset.buffers);
    } else {
      this.lastLensMode = lensKey;
    }
    const lensMode = LENS_INDEX[lensKey];
    const additive = theme.useAdditiveBlending ? 1.0 : 0.0;
    const pulses = filters.showSynapticPulses ? 1.0 : 0.0;
    const blackHole = sphereStyle === 5 || theme.visualTheme === 'blackhole';

    const hasPriorityOverlay =
      filters.focusNodeIndex !== null ||
      Boolean(filters.roiMode) ||
      Boolean(filters.radarMode) ||
      (filters.pathNodeIndices !== undefined && filters.pathNodeIndices.length >= 2);
    const edgeDensity = filters.edgeBudget ?? 1.00;
    const camDist = Math.hypot(
      camera.position[0] - camera.target[0],
      camera.position[1] - camera.target[1],
      camera.position[2] - camera.target[2],
    );
    const lodScale = Math.max(0.25, this.layoutRadius / 260);
    const lodCamDist = camDist / lodScale;
    const edgeBudget = hasPriorityOverlay
      ? ds.buffers.edgeCount
      : Math.max(0, Math.floor(ds.buffers.edgeCount * edgeDensity));
    const camTier = lodCamDist > 420 ? 2 : lodCamDist > MACRO_CAM_DIST ? 1 : 0;
    const thinning = theme.edgeThinning ?? 1.00;
    if (
      camTier !== this.lastCamTier ||
      edgeBudget !== this.lastEdgeBudget ||
      thinning !== this.lastThinning ||
      filters.minEdgeWeight !== this.lastMinWeight ||
      this.lastVisiblePrefix <= 0
    ) {
      this.lastVisiblePrefix = visiblePriorityPrefix(
        this.edgeDrawOrder,
        edgeBudget,
        lodCamDist,
        filters.minEdgeWeight,
        thinning,
        ds.buffers.edgeWeights,
        this.edgeLeafFlags,
        hasPriorityOverlay,
      );
      this.lastCamTier = camTier;
      this.lastEdgeBudget = edgeBudget;
      this.lastThinning = thinning;
      this.lastMinWeight = filters.minEdgeWeight;
    }
    const edgeDrawCount = Math.min(edgeBudget, this.lastVisiblePrefix || edgeBudget);
    this.lastVisibleEdges = edgeDrawCount;
    extractFrustumPlanes(this.viewProjMat, this.frustumPlanes);

    if (this.hdrSupported && !this.hdrReady && this.pixelWidth > 0 && this.pixelHeight > 0) {
      this.ensureHdrTarget(this.pixelWidth, this.pixelHeight);
    }
    const useHdrPass = this.hdrReady && this.progTone !== null;
    const linearOutput = useHdrPass ? 1.0 : 0.0;
    if (useHdrPass) {
      this.ensureHdrTarget(this.pixelWidth, this.pixelHeight);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.hdrFbo);
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    gl.viewport(0, 0, this.pixelWidth, this.pixelHeight);
    const bgHex = resolveHoloBackground(paletteMode, theme.backgroundColorHex);
    const clearRgb = resolveFramebufferClearColor(bgHex, useHdrPass);
    gl.clearColor(clearRgb[0], clearRgb[1], clearRgb[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    let drawCalls = 0;

    const focusSphereActive =
      filters.focusMode === 'sphere' &&
      filters.focusNodeIndex !== null &&
      filters.focusNodeIndex >= 0 &&
      filters.focusNodeIndex < ds.buffers.nodeCount &&
      this.progWire !== null;
    const bloomWillRun =
      useHdrPass &&
      (phase3c.uBloom > 1e-5) &&
      this.bloomReady;

    const ambientAmt = Math.max(0, theme.ambientVoid ?? DEFAULT_AMBIENT_VOID);
    if (ambientAmt > 1e-4) {
      drawCalls += this.drawAmbientPass(gl, ds, camDist, ambientAmt, timeSec, linearOutput);
    }

    // 0. Anillos holográficos Macro (antes de las fibras, aditivo, sin depth write)
    if (
      phase3c.uHoloRings > 1e-5 &&
      lodCamDist > 190 &&
      this.progRing &&
      this.vaoRing &&
      !(bloomWillRun && focusSphereActive)
    ) {
      this.rebuildRingGeometry(ds, lodCamDist, phase3c.uHoloRings);
      if (this.ringVertCount > 0) {
        gl.disable(gl.DEPTH_TEST);
        gl.depthMask(false);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
        gl.useProgram(this.progRing);
        gl.uniformMatrix4fv(this.uRing.uViewProj!, false, this.viewProjMat);
        gl.uniform1f(this.uRing.uLinearOutput!, linearOutput);
        gl.bindVertexArray(this.vaoRing);
        gl.drawArrays(gl.LINES, 0, this.ringVertCount);
        drawCalls++;
      }
    }

    // 1. Fibras Bézier como cintas screen-space (16 segmentos, anti-aliased)
    if (edgeDrawCount > 0 && this.progEdge) {
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.enable(gl.BLEND);
      if (additive > 0.5) {
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      } else {
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      }

      gl.useProgram(this.progEdge);
      gl.uniformMatrix4fv(this.uEdge.uViewProj!, false, this.viewProjMat);
      gl.uniform3fv(this.uEdge.uCamPos!, this.camPosScratch);
      gl.uniform2f(this.uEdge.uViewportSize!, Math.max(1, this.pixelWidth), Math.max(1, this.pixelHeight));
      gl.uniform1f(this.uEdge.uTime!, timeSec);
      gl.uniform1f(this.uEdge.uBreathAmp!, breathAmp);
      gl.uniform1f(this.uEdge.uCurvature!, theme.edgeCurvature);
      gl.uniform1f(this.uEdge.uMinWeight!, filters.minEdgeWeight);
      gl.uniform1f(this.uEdge.uIdleBright!, idleBright);
      gl.uniform1f(this.uEdge.uColorInt!, colorInt);
      gl.uniform1f(this.uEdge.uOpacity!, opacity);
      gl.uniform1f(this.uEdge.uPulses!, pulses);
      gl.uniform1f(this.uEdge.uFogDensity!, fogDensity);
      gl.uniform1f(this.uEdge.uAdditiveMode!, additive);
      gl.uniform1f(this.uEdge.uEdgeWidth!, theme.edgeWidth ?? 1.18);
      gl.uniform1f(this.uEdge.uEdgeHierarchy!, theme.edgeHierarchy ?? 0.72);
      gl.uniform1f(this.uEdge.uEdgeColorVar!, theme.edgeColorVar ?? 0.55);
      gl.uniform1f(this.uEdge.uEdgeDensity!, edgeDensity);
      gl.uniform1f(this.uEdge.uHdrMode!, useHdrPass ? 1.0 : 0.0);
      gl.uniform1f(this.uEdge.uCoreGradient!, coreGradient);
      gl.uniform1f(this.uEdge.uNoPastel!, noPastel);
      gl.uniform1f(this.uEdge.uUseCubic!, (theme.edgeBundling ?? 0.90) > 1e-6 ? 1.0 : 0.0);
      gl.uniform1f(this.uEdge.uCamDist!, lodCamDist);
      gl.uniform1f(this.uEdge.uEdgeThinning!, theme.edgeThinning ?? 1.00);
      gl.uniform1f(this.uEdge.uDepthAtten!, phase3c.uDepthAtten);
      gl.uniform1f(this.uEdge.uLinearOutput!, linearOutput);
      gl.uniform1f(this.uEdge.uSynapticPulse!, phase3c.uSynapticPulse);
      gl.uniform1f(this.uEdge.uSynapticPulseSpeed!, theme.synapticPulseSpeed ?? 0.55);
      gl.uniform4fv(this.uEdge.uFrustum0!, this.frustumPlanes.subarray(0, 4));
      gl.uniform4fv(this.uEdge.uFrustum1!, this.frustumPlanes.subarray(4, 8));
      gl.uniform4fv(this.uEdge.uFrustum2!, this.frustumPlanes.subarray(8, 12));
      gl.uniform4fv(this.uEdge.uFrustum3!, this.frustumPlanes.subarray(12, 16));
      gl.uniform4fv(this.uEdge.uFrustum4!, this.frustumPlanes.subarray(16, 20));
      gl.uniform4fv(this.uEdge.uFrustum5!, this.frustumPlanes.subarray(20, 24));
      gl.uniform1i(this.uEdge.uLensMode!, lensMode);
      gl.uniform3fv(this.uEdge.uClusterColor!, this.clusterColorUniform);
      gl.uniform3fv(this.uEdge.uClusterOklab!, this.clusterOklabUniform);
      gl.uniform3fv(this.uEdge.uClusterCentroid!, this.clusterCentroidUniform);
      gl.uniform1fv(this.uEdge.uClusterVisible!, this.clusterVisibleUniform);

      const macroLod = lodCamDist > MACRO_CAM_DIST;
      const curv = theme.edgeCurvature;
      const bund = theme.edgeBundling ?? 0.90;
      const segs = geometricLodSegments(this.layoutRadius * 0.28, curv, bund, macroLod);
      if (segs === 16) {
        gl.bindVertexArray(this.vaoEdgeMacro);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, EDGE_BEZIER_VERTS_MACRO, edgeDrawCount);
        drawCalls++;
      } else if (segs === 32) {
        gl.bindVertexArray(this.vaoEdgeLong);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, EDGE_BEZIER_VERTS_LONG, edgeDrawCount);
        drawCalls++;
      } else {
        gl.bindVertexArray(this.vaoEdge);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, EDGE_BEZIER_VERTS, edgeDrawCount);
        drawCalls++;
      }
    }

    // 2. Nodos bulk. En Agujero Negro: depth OFF + alpha no aditivo para ocluir hilos.
    if (ds.buffers.nodeCount > 0 && this.progPts) {
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.enable(gl.BLEND);
      if (!blackHole && sphereStyle === 1) {
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      } else {
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      }

      gl.useProgram(this.progPts);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.matcapTex);
      gl.uniform1i(this.uPts.uMatCap!, 0);
      gl.uniformMatrix4fv(this.uPts.uViewProj!, false, this.viewProjMat);
      gl.uniform3fv(this.uPts.uCamPos!, this.camPosScratch);
      gl.uniform1f(this.uPts.uTime!, timeSec);
      gl.uniform1f(this.uPts.uBreathAmp!, breathAmp);
      gl.uniform1f(this.uPts.uViewportH!, this.pixelHeight);
      gl.uniform1f(this.uPts.uGlobalSize!, nodeSizeScale);
      gl.uniform1f(this.uPts.uHubScale!, hubScale);
      gl.uniform1f(this.uPts.uFogDensity!, fogDensity);
      gl.uniform1f(this.uPts.uCoreGradient!, coreGradient);
      gl.uniform1f(this.uPts.uNoPastel!, noPastel);
      gl.uniform1f(this.uPts.uHubHierarchy!, phase3c.uHubHierarchy);
      gl.uniform1f(this.uPts.uCamDist!, camDist);
      gl.uniform1f(this.uPts.uDepthAtten!, phase3c.uDepthAtten);
      gl.uniform1f(this.uPts.uLinearOutput!, linearOutput);
      gl.uniform1f(this.uPts.uHoloGold!, holoGold);
      gl.uniform1i(this.uPts.uSphereStyle!, blackHole ? 5 : sphereStyle);
      gl.uniform1i(this.uPts.uLensMode!, lensMode);
      gl.uniform1f(this.uPts.uIdleBright!, idleBright);
      gl.uniform1f(this.uPts.uColorInt!, colorInt);
      gl.uniform1f(this.uPts.uOpacity!, opacity);
      gl.uniform1f(this.uPts.uLodDebug!, lodDebug);
      gl.uniform3fv(this.uPts.uClusterColor!, this.clusterColorUniform);
      gl.uniform3fv(this.uPts.uClusterCentroid!, this.clusterCentroidUniform);
      gl.uniform1fv(this.uPts.uClusterVisible!, this.clusterVisibleUniform);

      gl.bindVertexArray(this.vaoPts);
      gl.drawArrays(gl.POINTS, 0, ds.buffers.nodeCount);
      drawCalls++;
    }

    // 3. Hubs ordenados back-to-front, depth OFF (cero Z-fighting)
    if (
      this.hubIndices.length > 0 &&
      this.progHub &&
      (sphereStyle === 0 || sphereStyle === 3 || sphereStyle === 4 || sphereStyle === 5 || blackHole)
    ) {
      this.sortAndUploadHubsBackToFront(gl);
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

      gl.useProgram(this.progHub);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.matcapTex);
      gl.uniform1i(this.uHub.uMatCap!, 0);
      gl.uniformMatrix4fv(this.uHub.uView!, false, this.viewMat);
      gl.uniformMatrix4fv(this.uHub.uProj!, false, this.projMat);
      gl.uniform3fv(this.uHub.uCamPos!, this.camPosScratch);
      gl.uniform1f(this.uHub.uTime!, timeSec);
      gl.uniform1f(this.uHub.uBreathAmp!, breathAmp);
      gl.uniform1f(this.uHub.uGlobalSize!, nodeSizeScale);
      gl.uniform1f(this.uHub.uHubScale!, hubScale);
      gl.uniform1f(this.uHub.uFogDensity!, fogDensity);
      gl.uniform1f(this.uHub.uInjectPulse!, injectPulse);
      gl.uniform1f(this.uHub.uHubHierarchy!, phase3c.uHubHierarchy);
      gl.uniform1f(this.uHub.uCamDist!, camDist);
      gl.uniform1f(this.uHub.uDepthAtten!, phase3c.uDepthAtten);
      gl.uniform1f(this.uHub.uLinearOutput!, linearOutput);
      gl.uniform1f(this.uHub.uHoloGold!, holoGold);
      gl.uniform1i(this.uHub.uSphereStyle!, blackHole ? 5 : sphereStyle);
      gl.uniform1i(this.uHub.uLensMode!, lensMode);
      gl.uniform1f(this.uHub.uIdleBright!, idleBright);
      gl.uniform1f(this.uHub.uColorInt!, colorInt);
      gl.uniform1f(this.uHub.uOpacity!, opacity);
      gl.uniform1f(this.uHub.uLodDebug!, lodDebug);
      gl.uniform3fv(this.uHub.uClusterColor!, this.clusterColorUniform);
      gl.uniform1fv(this.uHub.uClusterVisible!, this.clusterVisibleUniform);

      gl.bindVertexArray(this.vaoHub);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.hubIndices.length);
      drawCalls++;
    }

    // 4. Esfera wireframe opcional en modo foco espacial (`sphere`)
    if (
      filters.focusMode === 'sphere' &&
      filters.focusNodeIndex !== null &&
      filters.focusNodeIndex >= 0 &&
      filters.focusNodeIndex < ds.buffers.nodeCount &&
      this.progWire
    ) {
      const idx3 = filters.focusNodeIndex * 3;
      const displayPos = getDisplayPositions(ds);
      this.focusCenterScratch[0] = displayPos[idx3]!;
      this.focusCenterScratch[1] = displayPos[idx3 + 1]!;
      this.focusCenterScratch[2] = displayPos[idx3 + 2]!;

      gl.disable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(this.progWire);
      gl.uniformMatrix4fv(this.uWire.uViewProj!, false, this.viewProjMat);
      gl.uniform3fv(this.uWire.uCenter!, this.focusCenterScratch);
      gl.uniform1f(this.uWire.uRadius!, filters.focusSphereRadius);

      gl.bindVertexArray(this.vaoWire);
      gl.drawArrays(gl.LINES, 0, this.wireVertCount);
      drawCalls++;
    }

    if (useHdrPass && this.progTone && this.hdrTex) {
      const bloomAmt = phase3c.uBloom;
      const useBloom =
        bloomAmt > 1e-5 &&
        this.bloomReady &&
        ((this.progBloomKaris !== null &&
          this.progBloomDown !== null &&
          this.progBloomUp !== null &&
          this.bloomUpTex[0] !== null) ||
          (this.progBloomBright !== null &&
            this.progBloomBlur !== null &&
            this.bloomTexA !== null &&
            this.bloomTexB !== null));
      if (useBloom) {
        drawCalls += this.renderBloomPasses(gl, phase3c.uBloomThreshold);
      }

      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.pixelWidth, this.pixelHeight);
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.disable(gl.BLEND);

      gl.useProgram(this.progTone);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.hdrTex);
      gl.uniform1i(this.uTone.uHdrTex!, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, useBloom ? (this.bloomUpTex[0] ?? this.bloomTexA ?? this.hdrTex) : this.hdrTex);
      gl.uniform1i(this.uTone.uBloomTex!, 1);
      const toneMapper = resolveToneMapper(theme.toneMapper);
      gl.uniform1f(this.uTone.uCoreSoften!, theme.hdrCoreSoften ?? 1.05);
      gl.uniform1f(this.uTone.uHdrGain!, resolveHdrGain(theme.hdrExposure, toneMapper));
      gl.uniform1f(this.uTone.uNoPastel!, noPastel);
      gl.uniform1f(this.uTone.uBloom!, useBloom ? bloomAmt : 0.0);
      gl.uniform1f(this.uTone.uToneMapper!, toneMapperUniform(toneMapper));
      gl.uniform1f(this.uTone.uAmbientVoid!, Math.max(0, Math.min(1, theme.ambientVoid ?? DEFAULT_AMBIENT_VOID)));

      gl.bindVertexArray(this.vaoTone);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      drawCalls++;
    }

    gl.bindVertexArray(null);
    this.lastDrawCalls = drawCalls;
  }

  private sortAndUploadHubsBackToFront(gl: WebGL2RenderingContext): void {
    const H = this.hubIndices.length;
    if (H === 0) return;

    const m = this.viewMat;
    const m2 = m[2]!;
    const m6 = m[6]!;
    const m10 = m[10]!;
    const m14 = m[14]!;
    const pos = this.hubPosArr;
    const depth = this.hubSortDepth;
    const order = this.hubSortOrder;

    for (let h = 0; h < H; h++) {
      const h3 = h * 3;
      depth[h] = m2 * pos[h3]! + m6 * pos[h3 + 1]! + m10 * pos[h3 + 2]! + m14;
    }

    for (let i = 1; i < H; i++) {
      const keyIdx = order[i]!;
      const keyDepth = depth[keyIdx]!;
      let j = i - 1;
      while (j >= 0 && depth[order[j]!]! > keyDepth) {
        order[j + 1] = order[j]!;
        j--;
      }
      order[j + 1] = keyIdx;
    }

    const sPos = this.hubSortedPosArr;
    const sMeta = this.hubSortedMetaArr;
    const sState = this.hubSortedStateArr;
    const meta = this.hubMetaArr;
    const state = this.hubStateArr;

    for (let outIdx = 0; outIdx < H; outIdx++) {
      const src = order[outIdx]!;
      const src3 = src * 3;
      const dst3 = outIdx * 3;
      sPos[dst3] = pos[src3]!;
      sPos[dst3 + 1] = pos[src3 + 1]!;
      sPos[dst3 + 2] = pos[src3 + 2]!;
      const src4 = src * 4;
      const dst4 = outIdx * 4;
      sMeta[dst4] = meta[src4]!;
      sMeta[dst4 + 1] = meta[src4 + 1]!;
      sMeta[dst4 + 2] = meta[src4 + 2]!;
      sMeta[dst4 + 3] = meta[src4 + 3]!;
      sState[dst4] = state[src4]!;
      sState[dst4 + 1] = state[src4 + 1]!;
      sState[dst4 + 2] = state[src4 + 2]!;
      sState[dst4 + 3] = state[src4 + 3]!;
      this.hubSortedPiArr[outIdx] = this.hubPiArr[src] ?? 0;
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufHubPos);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, sPos);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufHubMeta);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, sMeta);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufHubState);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, sState);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufHubPi);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.hubSortedPiArr);
  }

  public dispose(): void {
    if (this.canvas) {
      this.canvas.removeEventListener('webglcontextlost', this.handleContextLost);
      this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored);
    }

    const gl = this.gl;
    if (gl && !this.contextLost) {
      const bufs = [
        this.bufEdgeT,
        this.bufEdgeTMacro,
        this.bufEdgeTLong,
        this.bufEdgeP0,
        this.bufEdgeP1,
        this.bufEdgePc,
        this.bufEdgePc2,
        this.bufEdgeMeta,
        this.bufEdgeState,
        this.bufEdgeLens,
        this.bufEdgeFiber,
        this.bufDustPos,
        this.bufDustPhase,
        this.bufNebulaCorner,
        this.bufNebulaCenter,
        this.bufNebulaColor,
        this.bufNebulaRadius,
        this.bufPtsPos,
        this.bufPtsMeta,
        this.bufPtsState,
        this.bufPtsPi,
        this.bufHubCorner,
        this.bufHubPos,
        this.bufHubMeta,
        this.bufHubState,
        this.bufHubPi,
        this.bufWire,
      ];
      for (const b of bufs) {
        if (b) gl.deleteBuffer(b);
      }
      if (this.vaoEdge) gl.deleteVertexArray(this.vaoEdge);
      if (this.vaoEdgeMacro) gl.deleteVertexArray(this.vaoEdgeMacro);
      if (this.vaoEdgeLong) gl.deleteVertexArray(this.vaoEdgeLong);
      if (this.vaoPts) gl.deleteVertexArray(this.vaoPts);
      if (this.vaoHub) gl.deleteVertexArray(this.vaoHub);
      if (this.vaoWire) gl.deleteVertexArray(this.vaoWire);
      if (this.matcapTex) gl.deleteTexture(this.matcapTex);
      if (this.progEdge) gl.deleteProgram(this.progEdge);
      if (this.progPts) gl.deleteProgram(this.progPts);
      if (this.progHub) gl.deleteProgram(this.progHub);
      if (this.progWire) gl.deleteProgram(this.progWire);
      if (this.progTone) gl.deleteProgram(this.progTone);
      if (this.progRing) gl.deleteProgram(this.progRing);
      if (this.progBloomBright) gl.deleteProgram(this.progBloomBright);
      if (this.progBloomBlur) gl.deleteProgram(this.progBloomBlur);
      if (this.progBloomKaris) gl.deleteProgram(this.progBloomKaris);
      if (this.progBloomDown) gl.deleteProgram(this.progBloomDown);
      if (this.progBloomUp) gl.deleteProgram(this.progBloomUp);
      if (this.progDust) gl.deleteProgram(this.progDust);
      if (this.progNebula) gl.deleteProgram(this.progNebula);
      if (this.bufRing) gl.deleteBuffer(this.bufRing);
      if (this.vaoRing) gl.deleteVertexArray(this.vaoRing);
      if (this.vaoTone) gl.deleteVertexArray(this.vaoTone);
      if (this.vaoBloom) gl.deleteVertexArray(this.vaoBloom);
      if (this.vaoDust) gl.deleteVertexArray(this.vaoDust);
      if (this.vaoNebula) gl.deleteVertexArray(this.vaoNebula);
      if (this.hdrFbo) gl.deleteFramebuffer(this.hdrFbo);
      if (this.hdrTex) gl.deleteTexture(this.hdrTex);
      if (this.hdrDepth) gl.deleteRenderbuffer(this.hdrDepth);
      this.destroyBloomTargets();
    }

    this.gl = null;
    this.canvas = null;
    this.dataset = null;
  }

  private rebuildRingGeometry(ds: GraphDataset, camDist: number, holoRings: number): void {
    const gl = this.gl;
    if (!gl || !this.bufRing) {
      this.ringVertCount = 0;
      return;
    }
    const b = ds.buffers;
    for (let k = 0; k < 16; k++) {
      const stored = b.clusterRadii[k] ?? 0;
      this.clusterRadiusUniform[k] = resolveClusterRingRadius(stored, this.clusterMeanDist[k] ?? 0);
    }
    this.ringVertCount = fillHoloRingVertices(
      this.ringVertArr,
      Math.min(15, b.clusterCount),
      this.clusterCentroidUniform,
      this.clusterColorUniform,
      this.clusterRadiusUniform,
      this.clusterVisibleUniform,
      camDist,
      holoRings,
    );
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufRing);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.ringVertArr.subarray(0, this.ringVertCount * HOLO_RING_VERTEX_STRIDE));
  }

  private renderBloomPasses(gl: WebGL2RenderingContext, threshold: number): number {
    if (
      this.hdrTex &&
      this.progBloomKaris &&
      this.progBloomDown &&
      this.progBloomUp &&
      this.bloomMipFbo[0] &&
      this.bloomMipTex[0] &&
      this.bloomUpFbo[0] &&
      this.bloomMipTex[1] &&
      this.bloomMipTex[2] &&
      this.bloomMipTex[3] &&
      this.bloomMipFbo[1] &&
      this.bloomMipFbo[2] &&
      this.bloomMipFbo[3] &&
      this.bloomUpFbo[1] &&
      this.bloomUpFbo[2] &&
      this.bloomUpTex[0] &&
      this.bloomUpTex[1] &&
      this.bloomUpTex[2]
    ) {
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.disable(gl.BLEND);
      gl.bindVertexArray(this.vaoBloom ?? this.vaoTone);

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomMipFbo[0]);
      gl.viewport(0, 0, this.bloomMipW[0]!, this.bloomMipH[0]!);
      gl.useProgram(this.progBloomKaris);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.hdrTex);
      gl.uniform1i(this.uBloomKaris.uHdrTex!, 0);
      gl.uniform2f(this.uBloomKaris.uTexel!, 1 / Math.max(1, this.pixelWidth), 1 / Math.max(1, this.pixelHeight));
      gl.uniform1f(this.uBloomKaris.uBloomThreshold!, threshold);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      gl.useProgram(this.progBloomDown);
      gl.uniform1i(this.uBloomDown.uSrcTex!, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomMipFbo[1]);
      gl.viewport(0, 0, this.bloomMipW[1]!, this.bloomMipH[1]!);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.bloomMipTex[0]);
      gl.uniform2f(this.uBloomDown.uTexel!, 1 / Math.max(1, this.bloomMipW[0]!), 1 / Math.max(1, this.bloomMipH[0]!));
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomMipFbo[2]);
      gl.viewport(0, 0, this.bloomMipW[2]!, this.bloomMipH[2]!);
      gl.bindTexture(gl.TEXTURE_2D, this.bloomMipTex[1]);
      gl.uniform2f(this.uBloomDown.uTexel!, 1 / Math.max(1, this.bloomMipW[1]!), 1 / Math.max(1, this.bloomMipH[1]!));
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomMipFbo[3]);
      gl.viewport(0, 0, this.bloomMipW[3]!, this.bloomMipH[3]!);
      gl.bindTexture(gl.TEXTURE_2D, this.bloomMipTex[2]);
      gl.uniform2f(this.uBloomDown.uTexel!, 1 / Math.max(1, this.bloomMipW[2]!), 1 / Math.max(1, this.bloomMipH[2]!));
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      gl.useProgram(this.progBloomUp);
      gl.uniform1i(this.uBloomUp.uSrcTex!, 0);
      gl.uniform1i(this.uBloomUp.uPrevTex!, 1);
      gl.uniform1f(this.uBloomUp.uRadius!, 1.0);

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomUpFbo[2]);
      gl.viewport(0, 0, this.bloomMipW[2]!, this.bloomMipH[2]!);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.bloomMipTex[3]);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.bloomMipTex[2]);
      gl.uniform2f(this.uBloomUp.uTexel!, 1 / Math.max(1, this.bloomMipW[2]!), 1 / Math.max(1, this.bloomMipH[2]!));
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomUpFbo[1]);
      gl.viewport(0, 0, this.bloomMipW[1]!, this.bloomMipH[1]!);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.bloomUpTex[2]);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.bloomMipTex[1]);
      gl.uniform2f(this.uBloomUp.uTexel!, 1 / Math.max(1, this.bloomMipW[1]!), 1 / Math.max(1, this.bloomMipH[1]!));
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomUpFbo[0]);
      gl.viewport(0, 0, this.bloomMipW[0]!, this.bloomMipH[0]!);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.bloomUpTex[1]);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.bloomMipTex[0]);
      gl.uniform2f(this.uBloomUp.uTexel!, 1 / Math.max(1, this.bloomMipW[0]!), 1 / Math.max(1, this.bloomMipH[0]!));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return 7;
    }

    if (
      !this.hdrTex ||
      !this.bloomFboA ||
      !this.bloomFboB ||
      !this.bloomTexA ||
      !this.bloomTexB ||
      !this.progBloomBright ||
      !this.progBloomBlur
    ) {
      return 0;
    }
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.vaoBloom ?? this.vaoTone);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomFboA);
    gl.viewport(0, 0, this.bloomWidth, this.bloomHeight);
    gl.useProgram(this.progBloomBright);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.hdrTex);
    gl.uniform1i(this.uBloomBright.uHdrTex!, 0);
    gl.uniform1f(this.uBloomBright.uBloomThreshold!, threshold);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.useProgram(this.progBloomBlur);
    gl.uniform1i(this.uBloomBlur.uSrcTex!, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomFboB);
    gl.bindTexture(gl.TEXTURE_2D, this.bloomTexA);
    gl.uniform2f(this.uBloomBlur.uDirection!, 1 / Math.max(1, this.bloomWidth), 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomFboA);
    gl.bindTexture(gl.TEXTURE_2D, this.bloomTexB);
    gl.uniform2f(this.uBloomBlur.uDirection!, 0, 1 / Math.max(1, this.bloomHeight));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return 3;
  }

  private populateClusterUniforms(
    ds: GraphDataset,
    filters: GraphFilterState,
    theme: GraphThemeConfig,
  ): void {
    this.clusterColorUniform.fill(0.45);
    this.clusterVisibleUniform.fill(1.0);

    const b = ds.buffers;
    const copyLen = Math.min(16 * 3, b.clusterColorsRgb.length);
    for (let i = 0; i < copyLen; i++) {
      this.clusterColorUniform[i] = b.clusterColorsRgb[i]!;
    }

    // Slot 15 (Futuros [[?]]) si el dataset tiene menos de 16 clusters
    if (b.clusterColorsRgb.length < 16 * 3) {
      this.clusterColorUniform[15 * 3] = 0.56;
      this.clusterColorUniform[15 * 3 + 1] = 0.78;
      this.clusterColorUniform[15 * 3 + 2] = 0.96;
    }

    this.clusterCentroidUniform.fill(0);
    const copyC = Math.min(16 * 3, b.clusterCentroids.length);
    for (let i = 0; i < copyC; i++) {
      this.clusterCentroidUniform[i] = b.clusterCentroids[i]!;
    }

    if ((filters.lensMode ?? 'topics') === 'classes') {
      for (let k = 0; k < CLASS_RGB.length; k++) {
        const rgb = CLASS_RGB[k]!;
        this.clusterColorUniform[k * 3] = rgb[0];
        this.clusterColorUniform[k * 3 + 1] = rgb[1];
        this.clusterColorUniform[k * 3 + 2] = rgb[2];
        this.clusterVisibleUniform[k] = 1.0;
      }
      return;
    }

    const enabledSet = filters.enabledClusterIds ? new Set(filters.enabledClusterIds) : null;
    for (let k = 0; k < ds.clusters.length && k < 16; k++) {
      const c = ds.clusters[k];
      if (!c) continue;
      this.clusterColorUniform[k * 3] = c.colorRgb[0];
      this.clusterColorUniform[k * 3 + 1] = c.colorRgb[1];
      this.clusterColorUniform[k * 3 + 2] = c.colorRgb[2];
      const isEnabled =
        c.enabled !== false && (enabledSet === null || enabledSet.has(c.id));
      this.clusterVisibleUniform[k] = isEnabled ? 1.0 : 0.0;
    }

    const paletteMode = resolveEffectivePaletteMode(theme);
    if (paletteMode === 'oklch' || paletteMode === 'stellar') {
      // Conserva los colores OKLCH / estelares ya copiados del dataset.
    } else if (paletteMode === 'metallic') {
      applyColorPalette(this.clusterColorUniform, 'metallic');
    } else if (paletteMode === 'holo-neuronal') {
      applyColorPalette(this.clusterColorUniform, 'holo-neuronal');
    } else if (paletteMode === 'sinapsis-bio') {
      applyColorPalette(this.clusterColorUniform, 'sinapsis-bio');
    } else if (!theme.colorPalette && (theme.visualTheme === 'blackhole' || (theme.sphereStyle ?? 1) === 5)) {
      applyVisualPalette(this.clusterColorUniform, 'blackhole');
    } else {
      applyColorPalette(this.clusterColorUniform, 'cosmic');
    }

    linearizeSrgbBuffer(this.clusterColorUniform);
    fillClusterOklabFromLinear(this.clusterColorUniform, this.clusterOklabUniform);
  }

  private rebuildEdgeDrawOrder(dataset: GraphDataset): void {
    const b = dataset.buffers;
    const csr = ensureDatasetCsr(dataset);
    if (this.nodeDegrees.length !== b.nodeCount) this.nodeDegrees = new Uint32Array(b.nodeCount);
    fillDegreesForPriority(b, csr, this.nodeDegrees);
    this.edgeDrawOrder = computeEdgeDrawOrder({
      edgeCount: b.edgeCount,
      nodeCount: b.nodeCount,
      edgeSources: b.edgeSources,
      edgeTargets: b.edgeTargets,
      edgeWeights: b.edgeWeights,
      edgeKindFlags: b.edgeKindFlags,
      nodeFlags: b.nodeFlags,
      clusterL1: b.nodeClusterIds,
      degrees: this.nodeDegrees,
    });
    if (this.edgeLeafFlags.length !== b.edgeCount) this.edgeLeafFlags = new Uint8Array(b.edgeCount);
    for (let e = 0; e < b.edgeCount; e++) {
      const u = b.edgeSources[e]!;
      const v = b.edgeTargets[e]!;
      this.edgeLeafFlags[e] = isLeafEdge(u, v, this.nodeDegrees, b.nodeFlags) ? 1 : 0;
    }
  }

  private fillPermutedEdgeAttribs(dataset: GraphDataset): void {
    const b = dataset.buffers;
    const E = b.edgeCount;
    const cp = getDisplayControlPoints(dataset);
    const cp2 = getDisplayControlPoints2(dataset);
    for (let i = 0; i < E; i++) {
      const e = this.edgeDrawOrder[i] ?? i;
      const s = b.edgeSources[e]!;
      const t = b.edgeTargets[e]!;
      const e4 = i * 4;
      const e3 = i * 3;
      const src3 = e * 3;
      this.edgeMetaArr[e4] = b.edgeWeights[e]!;
      this.edgeMetaArr[e4 + 1] = this.displayClusterId(b, s);
      this.edgeMetaArr[e4 + 2] = this.displayClusterId(b, t);
      const leafBit = (this.edgeLeafFlags[e] ?? 0) !== 0 ? LEAF_EDGE_META_BIT : 0;
      const relType = resolveEdgeRelType(b, e, dataset.edges[e]);
      this.edgeMetaArr[e4 + 3] = packEdgeMetaW(b.edgeKindFlags[e]!, relType, leafBit);

      this.edgeStateArr[e4] = b.edgeFocusState[e * 2] ?? 1.0;
      this.edgeStateArr[e4 + 1] = b.edgeFocusState[e * 2 + 1] ?? 0.0;
      this.edgeStateArr[e4 + 2] = b.nodeRecency[s] ?? 0.5;
      this.edgeStateArr[e4 + 3] = b.nodeRecency[t] ?? 0.5;

      this.edgeLensArr[e4] = b.nodeBridgeScore[s] ?? 0;
      this.edgeLensArr[e4 + 1] = b.nodeBridgeScore[t] ?? 0;
      this.edgeLensArr[e4 + 2] = b.nodeInfoDensity[s] ?? 0.35;
      this.edgeLensArr[e4 + 3] = b.nodeInfoDensity[t] ?? 0.35;

      const f3 = i * 3;
      this.edgeFiberArr[f3] = b.edgeBundleDensity?.[e] ?? 1;
      this.edgeFiberArr[f3 + 1] = b.edgeFiberClass?.[e] ?? ((b.nodeClusterIds[s] ?? 0) !== (b.nodeClusterIds[t] ?? 0) ? 1 : 0);
      this.edgeFiberArr[f3 + 2] = b.edgeHopPacked?.[e] ?? 0;

      this.edgePcArr[e3] = cp[src3]!;
      this.edgePcArr[e3 + 1] = cp[src3 + 1]!;
      this.edgePcArr[e3 + 2] = cp[src3 + 2]!;
      this.edgePc2Arr[e3] = cp2[src3]!;
      this.edgePc2Arr[e3 + 1] = cp2[src3 + 1]!;
      this.edgePc2Arr[e3 + 2] = cp2[src3 + 2]!;
    }
  }

  private uploadPermutedControlPoints(): void {
    const gl = this.gl;
    const ds = this.dataset;
    if (!gl || !ds) return;
    const cp = getDisplayControlPoints(ds);
    const cp2 = getDisplayControlPoints2(ds);
    const E = this.edgeDrawOrder.length;
    for (let i = 0; i < E; i++) {
      const src3 = (this.edgeDrawOrder[i] ?? i) * 3;
      const e3 = i * 3;
      this.edgePcArr[e3] = cp[src3]!;
      this.edgePcArr[e3 + 1] = cp[src3 + 1]!;
      this.edgePcArr[e3 + 2] = cp[src3 + 2]!;
      this.edgePc2Arr[e3] = cp2[src3]!;
      this.edgePc2Arr[e3 + 1] = cp2[src3 + 1]!;
      this.edgePc2Arr[e3 + 2] = cp2[src3 + 2]!;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufEdgePc);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.edgePcArr);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufEdgePc2);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.edgePc2Arr);
  }

  private bindEdgeVao(
    gl: WebGL2RenderingContext,
    vao: WebGLVertexArrayObject | null,
    ribbonBuf: WebGLBuffer | null,
    vertCount: number,
  ): void {
    gl.bindVertexArray(vao);
    const ribbonVerts = new Float32Array(vertCount * 2);
    const segments = Math.max(1, vertCount / 2 - 1);
    for (let k = 0; k <= segments; k++) {
      const t = k / segments;
      const off = k * 4;
      ribbonVerts[off] = t;
      ribbonVerts[off + 1] = -1.0;
      ribbonVerts[off + 2] = t;
      ribbonVerts[off + 3] = 1.0;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, ribbonBuf);
    gl.bufferData(gl.ARRAY_BUFFER, ribbonVerts, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufEdgeP0);
    gl.bufferData(gl.ARRAY_BUFFER, this.edgeP0Arr, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(1, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufEdgeP1);
    gl.bufferData(gl.ARRAY_BUFFER, this.edgeP1Arr, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(2, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufEdgePc);
    gl.bufferData(gl.ARRAY_BUFFER, this.edgePcArr, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 3, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(3, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufEdgeMeta);
    gl.bufferData(gl.ARRAY_BUFFER, this.edgeMetaArr, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(4, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufEdgeState);
    gl.bufferData(gl.ARRAY_BUFFER, this.edgeStateArr, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(5);
    gl.vertexAttribPointer(5, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(5, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufEdgeLens);
    gl.bufferData(gl.ARRAY_BUFFER, this.edgeLensArr, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(6);
    gl.vertexAttribPointer(6, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(6, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufEdgePc2);
    gl.bufferData(gl.ARRAY_BUFFER, this.edgePc2Arr, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(7);
    gl.vertexAttribPointer(7, 3, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(7, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufEdgeFiber);
    gl.bufferData(gl.ARRAY_BUFFER, this.edgeFiberArr, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(8);
    gl.vertexAttribPointer(8, 3, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(8, 1);
  }

  private ensureAnalyticAttributes(dataset: GraphDataset): void {
    const b = dataset.buffers;
    const N = b.nodeCount;
    if (!b.nodeParticipationPi || b.nodeParticipationPi.length !== N) {
      b.nodeParticipationPi = new Float32Array(N);
    }
    if (!b.nodeMixEntropy || b.nodeMixEntropy.length !== N) {
      b.nodeMixEntropy = new Float32Array(N);
    }
    const csr = ensureDatasetCsr(dataset);
    computeParticipationAndEntropy(
      N,
      csr,
      b.nodeClusterIds,
      b.nodeFlags,
      b.nodeParticipationPi,
      b.nodeMixEntropy,
    );
    const E = b.edgeCount;
    if (!b.edgeBundleDensity || b.edgeBundleDensity.length !== E) {
      b.edgeBundleDensity = new Float32Array(E);
    }
    if (!b.edgeFiberClass || b.edgeFiberClass.length !== E) {
      b.edgeFiberClass = new Float32Array(E);
    }
    if (this.nodeDegrees.length !== N) this.nodeDegrees = new Uint32Array(N);
    fillDegreesForPriority(b, csr, this.nodeDegrees);
    computeBundleDensityFactors(
      E,
      b.edgeSources,
      b.edgeTargets,
      b.nodeClusterIds,
      b.nodeClusterL0,
      this.nodeDegrees,
      b.edgeBundleDensity,
      b.edgeFiberClass,
    );
    if (!b.nodeHopDist || b.nodeHopDist.length !== N) b.nodeHopDist = new Uint8Array(N);
    if (!b.edgeHopPacked || b.edgeHopPacked.length !== E) b.edgeHopPacked = new Float32Array(E);
    computeHubHopDistances(N, csr, b.nodeFlags, this.nodeDegrees, b.nodeHopDist);
    fillEdgeHopAttribs(E, b.edgeSources, b.edgeTargets, b.nodeHopDist, b.edgeHopPacked);
  }

  private displayClusterId(buffers: GraphSimulationBuffers, nodeIndex: number): number {
    if (this.lastLensMode === 'classes') {
      return buffers.nodeClassIds?.[nodeIndex] ?? 7;
    }
    return buffers.nodeClusterIds[nodeIndex]!;
  }

  private rebuildGlResources(): void {
    if (!this.canvas) return;
    const gl = this.canvas.getContext('webgl2', {
      antialias: false,
      alpha: false,
      depth: true,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    if (!gl) {
      throw new Error('WebGL2 no está disponible en este dispositivo/WebView.');
    }
    this.gl = gl;

    this.progEdge = this.createProgram(gl, EDGE_VERTEX_SHADER, EDGE_FRAGMENT_SHADER, 'Edges');
    this.progPts = this.createProgram(gl, POINTS_VERTEX_SHADER, POINTS_FRAGMENT_SHADER, 'Points');
    this.progHub = this.createProgram(gl, HUB_VERTEX_SHADER, HUB_FRAGMENT_SHADER, 'Hubs');
    this.progWire = this.createProgram(gl, WIRE_VERTEX_SHADER, WIRE_FRAGMENT_SHADER, 'Wire');
    this.progTone = this.createProgram(gl, TONEMAP_VERTEX_SHADER, TONEMAP_FRAGMENT_SHADER, 'ToneMap');
    this.progRing = this.createProgram(gl, RING_VERTEX_SHADER, RING_FRAGMENT_SHADER, 'Rings');
    this.progBloomBright = this.createProgram(gl, TONEMAP_VERTEX_SHADER, BLOOM_BRIGHT_FRAGMENT_SHADER, 'BloomBright');
    this.progBloomBlur = this.createProgram(gl, TONEMAP_VERTEX_SHADER, BLOOM_BLUR_FRAGMENT_SHADER, 'BloomBlur');
    this.progBloomKaris = this.createProgram(gl, TONEMAP_VERTEX_SHADER, BLOOM_KARIS_FRAGMENT_SHADER, 'BloomKaris');
    this.progBloomDown = this.createProgram(gl, TONEMAP_VERTEX_SHADER, BLOOM_KAWASE_DOWN_FRAGMENT_SHADER, 'BloomDown');
    this.progBloomUp = this.createProgram(gl, TONEMAP_VERTEX_SHADER, BLOOM_KAWASE_UP_FRAGMENT_SHADER, 'BloomUp');
    this.progDust = this.createProgram(gl, AMBIENT_DUST_VERTEX_SHADER, AMBIENT_DUST_FRAGMENT_SHADER, 'AmbientDust');
    this.progNebula = this.createProgram(gl, AMBIENT_NEBULA_VERTEX_SHADER, AMBIENT_NEBULA_FRAGMENT_SHADER, 'AmbientNebula');

    const extFloat = gl.getExtension('EXT_color_buffer_float');
    const extHalf = gl.getExtension('EXT_color_buffer_half_float');
    this.hdrSupported = Boolean(extFloat || extHalf);
    this.hdrReady = false;
    this.hdrFbo = null;
    this.hdrTex = null;
    this.hdrDepth = null;
    this.bloomReady = false;
    this.bloomFboA = null;
    this.bloomFboB = null;
    this.bloomTexA = null;
    this.bloomTexB = null;
    this.vaoTone = gl.createVertexArray();
    this.vaoBloom = gl.createVertexArray();

    this.uEdge = this.lookupUniforms(gl, this.progEdge, [
      'uViewProj', 'uCamPos', 'uViewportSize', 'uTime', 'uBreathAmp', 'uCurvature', 'uMinWeight',
      'uIdleBright', 'uColorInt', 'uOpacity', 'uPulses', 'uFogDensity', 'uAdditiveMode',
      'uEdgeWidth', 'uEdgeHierarchy', 'uEdgeColorVar', 'uEdgeDensity', 'uHdrMode',
      'uCoreGradient', 'uNoPastel',
      'uUseCubic', 'uCamDist', 'uEdgeThinning', 'uDepthAtten', 'uLinearOutput',
      'uSynapticPulse', 'uSynapticPulseSpeed',
      'uFrustum0', 'uFrustum1', 'uFrustum2', 'uFrustum3', 'uFrustum4', 'uFrustum5',
      'uLensMode', 'uClusterColor', 'uClusterOklab', 'uClusterCentroid', 'uClusterVisible',
    ]);
    this.uTone = this.lookupUniforms(gl, this.progTone, ['uHdrTex', 'uBloomTex', 'uCoreSoften', 'uHdrGain', 'uNoPastel', 'uBloom', 'uToneMapper', 'uAmbientVoid']);
    this.uPts = this.lookupUniforms(gl, this.progPts, [
      'uViewProj', 'uCamPos', 'uTime', 'uBreathAmp', 'uViewportH', 'uGlobalSize',
      'uHubScale', 'uFogDensity', 'uCoreGradient', 'uNoPastel', 'uSphereStyle', 'uLensMode', 'uMatCap',
      'uIdleBright', 'uColorInt', 'uOpacity', 'uLodDebug', 'uClusterColor', 'uClusterCentroid', 'uClusterVisible',
      'uHubHierarchy', 'uCamDist', 'uDepthAtten', 'uHoloGold', 'uLinearOutput',
    ]);
    this.uHub = this.lookupUniforms(gl, this.progHub, [
      'uView', 'uProj', 'uCamPos', 'uTime', 'uBreathAmp', 'uGlobalSize',
      'uHubScale', 'uFogDensity', 'uInjectPulse', 'uSphereStyle', 'uLensMode', 'uMatCap',
      'uIdleBright', 'uColorInt', 'uOpacity', 'uLodDebug', 'uClusterColor', 'uClusterVisible',
      'uHubHierarchy', 'uCamDist', 'uDepthAtten', 'uHoloGold', 'uLinearOutput',
    ]);
    this.uWire = this.lookupUniforms(gl, this.progWire, ['uViewProj', 'uCenter', 'uRadius']);
    this.uRing = this.lookupUniforms(gl, this.progRing, ['uViewProj', 'uLinearOutput']);
    this.uBloomBright = this.lookupUniforms(gl, this.progBloomBright, ['uHdrTex', 'uBloomThreshold']);
    this.uBloomBlur = this.lookupUniforms(gl, this.progBloomBlur, ['uSrcTex', 'uDirection']);
    this.uBloomKaris = this.lookupUniforms(gl, this.progBloomKaris, ['uHdrTex', 'uTexel', 'uBloomThreshold']);
    this.uBloomDown = this.lookupUniforms(gl, this.progBloomDown, ['uSrcTex', 'uTexel']);
    this.uBloomUp = this.lookupUniforms(gl, this.progBloomUp, ['uSrcTex', 'uPrevTex', 'uTexel', 'uRadius']);
    this.uDust = this.lookupUniforms(gl, this.progDust, ['uViewProj', 'uCamTarget', 'uCamDist', 'uLayoutRadius', 'uTime', 'uPixelScale', 'uOpacity']);
    this.uNebula = this.lookupUniforms(gl, this.progNebula, ['uViewProj', 'uCamRight', 'uCamUp', 'uOpacity', 'uCamDist', 'uLayoutRadius']);

    this.matcapTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.matcapTex);
    if (this.matcapCanvas) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.matcapCanvas);
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this.vaoEdge = gl.createVertexArray();
    this.vaoEdgeMacro = gl.createVertexArray();
    this.vaoEdgeLong = gl.createVertexArray();
    this.bufEdgeT = gl.createBuffer();
    this.bufEdgeTMacro = gl.createBuffer();
    this.bufEdgeTLong = gl.createBuffer();
    this.bufEdgeP0 = gl.createBuffer();
    this.bufEdgeP1 = gl.createBuffer();
    this.bufEdgePc = gl.createBuffer();
    this.bufEdgePc2 = gl.createBuffer();
    this.bufEdgeMeta = gl.createBuffer();
    this.bufEdgeState = gl.createBuffer();
    this.bufEdgeLens = gl.createBuffer();
    this.bufEdgeFiber = gl.createBuffer();

    this.vaoDust = gl.createVertexArray();
    this.bufDustPos = gl.createBuffer();
    this.bufDustPhase = gl.createBuffer();
    this.vaoNebula = gl.createVertexArray();
    this.bufNebulaCorner = gl.createBuffer();
    this.bufNebulaCenter = gl.createBuffer();
    this.bufNebulaColor = gl.createBuffer();
    this.bufNebulaRadius = gl.createBuffer();
    gl.bindVertexArray(this.vaoNebula);
    const nebulaCorners = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufNebulaCorner);
    gl.bufferData(gl.ARRAY_BUFFER, nebulaCorners, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufNebulaCenter);
    gl.bufferData(gl.ARRAY_BUFFER, this.nebulaCenterArr, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufNebulaColor);
    gl.bufferData(gl.ARRAY_BUFFER, this.nebulaColorArr, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(2, 1);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufNebulaRadius);
    gl.bufferData(gl.ARRAY_BUFFER, this.nebulaRadiusArr, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(3, 1);
    gl.bindVertexArray(null);

    this.vaoPts = gl.createVertexArray();
    this.bufPtsPos = gl.createBuffer();
    this.bufPtsMeta = gl.createBuffer();
    this.bufPtsState = gl.createBuffer();
    this.bufPtsPi = gl.createBuffer();

    this.vaoHub = gl.createVertexArray();
    this.bufHubCorner = gl.createBuffer();
    this.bufHubPos = gl.createBuffer();
    this.bufHubMeta = gl.createBuffer();
    this.bufHubState = gl.createBuffer();
    this.bufHubPi = gl.createBuffer();

    this.vaoRing = gl.createVertexArray();
    this.bufRing = gl.createBuffer();
    gl.bindVertexArray(this.vaoRing);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufRing);
    gl.bufferData(gl.ARRAY_BUFFER, this.ringVertArr.byteLength, gl.DYNAMIC_DRAW);
    const ringStride = HOLO_RING_VERTEX_STRIDE * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, ringStride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, ringStride, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, ringStride, 24);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, ringStride, 28);

    this.vaoWire = gl.createVertexArray();
    this.bufWire = gl.createBuffer();
    const wireVerts = buildWireSphereVertices();
    this.wireVertCount = wireVerts.length / 3;
    gl.bindVertexArray(this.vaoWire);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufWire);
    gl.bufferData(gl.ARRAY_BUFFER, wireVerts, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
  }

  private createProgram(
    gl: WebGL2RenderingContext,
    vsSrc: string,
    fsSrc: string,
    label: string,
  ): WebGLProgram {
    const compile = (type: number, src: string): WebGLShader => {
      const shader = gl.createShader(type);
      if (!shader) throw new Error(`No se pudo crear shader (${label}).`);
      gl.shaderSource(shader, src);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(shader) ?? 'Error de compilación GLSL';
        gl.deleteShader(shader);
        throw new Error(`Shader ${label}: ${log}`);
      }
      return shader;
    };

    const vs = compile(gl.VERTEX_SHADER, vsSrc);
    const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
    const prog = gl.createProgram();
    if (!prog) throw new Error(`No se pudo crear programa (${label}).`);
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(prog) ?? 'Error de enlace GLSL';
      gl.deleteProgram(prog);
      throw new Error(`Link ${label}: ${log}`);
    }
    return prog;
  }

  private lookupUniforms(
    gl: WebGL2RenderingContext,
    program: WebGLProgram,
    names: string[],
  ): UniformMap {
    const map: UniformMap = {};
    for (let i = 0; i < names.length; i++) {
      const n = names[i]!;
      // Fallback `[0]` obligatorio para arrays de uniformes en WebKit / iOS Metal ANGLE
      map[n] = gl.getUniformLocation(program, n) ?? gl.getUniformLocation(program, `${n}[0]`);
    }
    return map;
  }
}

function buildWireSphereVertices(): Float32Array {
  const pts: number[] = [];
  const rings = 36;
  for (let ring = 0; ring < 3; ring++) {
    for (let i = 0; i < rings; i++) {
      const a0 = (i / rings) * Math.PI * 2;
      const a1 = ((i + 1) / rings) * Math.PI * 2;
      if (ring === 0) {
        pts.push(Math.cos(a0), Math.sin(a0), 0, Math.cos(a1), Math.sin(a1), 0);
      } else if (ring === 1) {
        pts.push(Math.cos(a0), 0, Math.sin(a0), Math.cos(a1), 0, Math.sin(a1));
      } else {
        pts.push(0, Math.cos(a0), Math.sin(a0), 0, Math.cos(a1), Math.sin(a1));
      }
    }
  }
  return new Float32Array(pts);
}
