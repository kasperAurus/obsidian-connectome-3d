import { hexToRgbNormalized } from '../buffers';
import { mat4Create, mat4LookAt, mat4Multiply, mat4Perspective } from '../math/mat4';
import {
  AuxNodeFlag,
  COSMIC_PALETTE_HEX,
  METALLIC_PALETTE_HEX,
  NodeFlag,
  STELLAR_PALETTE_HEX,
  type CameraState,
  type ColorPaletteMode,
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
  EDGE_BEZIER_SEGMENTS,
  EDGE_BEZIER_VERTS,
  EDGE_FRAGMENT_SHADER,
  EDGE_VERTEX_SHADER,
  HUB_FRAGMENT_SHADER,
  HUB_VERTEX_SHADER,
  POINTS_FRAGMENT_SHADER,
  POINTS_VERTEX_SHADER,
  TONEMAP_FRAGMENT_SHADER,
  TONEMAP_VERTEX_SHADER,
  WIRE_FRAGMENT_SHADER,
  WIRE_VERTEX_SHADER,
} from './shaders';

const LENS_INDEX: Record<LensMode, number> = {
  topics: 0,
  recency: 1,
  bridges: 2,
  density: 3,
};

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

  private uEdge: UniformMap = {};
  private uPts: UniformMap = {};
  private uHub: UniformMap = {};
  private uWire: UniformMap = {};
  private uTone: UniformMap = {};

  private vaoEdge: WebGLVertexArrayObject | null = null;
  private vaoPts: WebGLVertexArrayObject | null = null;
  private vaoHub: WebGLVertexArrayObject | null = null;
  private vaoWire: WebGLVertexArrayObject | null = null;
  private vaoTone: WebGLVertexArrayObject | null = null;

  private hdrFbo: WebGLFramebuffer | null = null;
  private hdrTex: WebGLTexture | null = null;
  private hdrDepth: WebGLRenderbuffer | null = null;
  private hdrSupported = false;
  private hdrReady = false;
  private hdrWidth = 0;
  private hdrHeight = 0;

  private bufEdgeT: WebGLBuffer | null = null;
  private bufEdgeP0: WebGLBuffer | null = null;
  private bufEdgeP1: WebGLBuffer | null = null;
  private bufEdgePc: WebGLBuffer | null = null;
  private bufEdgeMeta: WebGLBuffer | null = null;
  private bufEdgeState: WebGLBuffer | null = null;
  private bufEdgeLens: WebGLBuffer | null = null;

  private bufPtsPos: WebGLBuffer | null = null;
  private bufPtsMeta: WebGLBuffer | null = null;
  private bufPtsState: WebGLBuffer | null = null;

  private bufHubCorner: WebGLBuffer | null = null;
  private bufHubPos: WebGLBuffer | null = null;
  private bufHubMeta: WebGLBuffer | null = null;
  private bufHubState: WebGLBuffer | null = null;

  private bufWire: WebGLBuffer | null = null;
  private wireVertCount = 0;

  private dataset: GraphDataset | null = null;
  private hubIndices: Int32Array = new Int32Array(0);
  private hubSortOrder: Int32Array = new Int32Array(0);
  private hubSortDepth: Float32Array = new Float32Array(0);

  // Scratch buffers preasignados (Zero-GC en syncDynamicBuffers / renderFrame)
  private edgeP0Arr: Float32Array = new Float32Array(0);
  private edgeP1Arr: Float32Array = new Float32Array(0);
  private edgeMetaArr: Float32Array = new Float32Array(0);
  private edgeStateArr: Float32Array = new Float32Array(0);
  private edgeLensArr: Float32Array = new Float32Array(0);
  private ptsMetaArr: Float32Array = new Float32Array(0);
  private ptsStateArr: Float32Array = new Float32Array(0);
  private hubPosArr: Float32Array = new Float32Array(0);
  private hubMetaArr: Float32Array = new Float32Array(0);
  private hubStateArr: Float32Array = new Float32Array(0);
  private hubSortedPosArr: Float32Array = new Float32Array(0);
  private hubSortedMetaArr: Float32Array = new Float32Array(0);
  private hubSortedStateArr: Float32Array = new Float32Array(0);

  private readonly viewMat = mat4Create();
  private readonly projMat = mat4Create();
  private readonly viewProjMat = mat4Create();
  private readonly clusterColorUniform = new Float32Array(16 * 3);
  private readonly clusterCentroidUniform = new Float32Array(16 * 3);
  private readonly clusterVisibleUniform = new Float32Array(16);
  private readonly focusCenterScratch = new Float32Array(3);
  private readonly camPosScratch = new Float32Array(3);

  private viewWidthCss = 1;
  private viewHeightCss = 1;
  private pixelWidth = 1;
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
    this.hubSortOrder = new Int32Array(H);
    this.hubSortDepth = new Float32Array(H);
    for (let h = 0; h < H; h++) {
      this.hubSortOrder[h] = h;
    }

    // Preasignar arrays para GPU
    this.edgeP0Arr = new Float32Array(E * 3);
    this.edgeP1Arr = new Float32Array(E * 3);
    this.edgeMetaArr = new Float32Array(E * 4);
    this.edgeStateArr = new Float32Array(E * 4);
    this.edgeLensArr = new Float32Array(E * 4);

    for (let e = 0; e < E; e++) {
      const s = b.edgeSources[e]!;
      const t = b.edgeTargets[e]!;
      const e4 = e * 4;
      this.edgeMetaArr[e4] = b.edgeWeights[e]!;
      this.edgeMetaArr[e4 + 1] = b.nodeClusterIds[s]!;
      this.edgeMetaArr[e4 + 2] = b.nodeClusterIds[t]!;
      this.edgeMetaArr[e4 + 3] = (b.edgeKindFlags[e]! & 255) | ((b.edgeRelationType[e] ?? 0) << 8);

      this.edgeStateArr[e4] = b.edgeFocusState[e * 2] ?? 1.0;
      this.edgeStateArr[e4 + 1] = b.edgeFocusState[e * 2 + 1] ?? 0.0;
      this.edgeStateArr[e4 + 2] = b.nodeRecency[s] ?? 0.5;
      this.edgeStateArr[e4 + 3] = b.nodeRecency[t] ?? 0.5;

      this.edgeLensArr[e4] = b.nodeBridgeScore[s] ?? 0;
      this.edgeLensArr[e4 + 1] = b.nodeBridgeScore[t] ?? 0;
      this.edgeLensArr[e4 + 2] = b.nodeInfoDensity[s] ?? 0.35;
      this.edgeLensArr[e4 + 3] = b.nodeInfoDensity[t] ?? 0.35;
    }

    // VAO Fibras (Cintas Bézier instanciadas en espacio de pantalla — gl.TRIANGLE_STRIP)
    gl.bindVertexArray(this.vaoEdge);

    const ribbonVerts = new Float32Array(EDGE_BEZIER_VERTS * 2);
    for (let k = 0; k <= EDGE_BEZIER_SEGMENTS; k++) {
      const t = k / EDGE_BEZIER_SEGMENTS;
      const off = k * 4;
      ribbonVerts[off] = t;
      ribbonVerts[off + 1] = -1.0;
      ribbonVerts[off + 2] = t;
      ribbonVerts[off + 3] = 1.0;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufEdgeT);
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
    gl.bufferData(gl.ARRAY_BUFFER, b.edgeControlPoints, gl.DYNAMIC_DRAW);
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

    // VAO Nodos bulk (gl.POINTS)
    this.ptsMetaArr = new Float32Array(N * 4);
    this.ptsStateArr = new Float32Array(N * 4);
    for (let i = 0; i < N; i++) {
      const i4 = i * 4;
      this.ptsMetaArr[i4] = b.nodeRadii[i]!;
      this.ptsMetaArr[i4 + 1] = b.nodeClusterIds[i]!;
      this.ptsMetaArr[i4 + 2] = b.nodeWeights[i]!;
      this.ptsMetaArr[i4 + 3] = b.nodeFlags[i]!;

      this.ptsStateArr[i4] = b.nodeFocusState[i] ?? 1.0;
      this.ptsStateArr[i4 + 1] = b.nodeRecency[i] ?? 0.5;
      this.ptsStateArr[i4 + 2] = b.nodeBridgeScore[i] ?? 0;
      this.ptsStateArr[i4 + 3] = b.nodeInfoDensity[i] ?? 0.35;
    }

    gl.bindVertexArray(this.vaoPts);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufPtsPos);
    gl.bufferData(gl.ARRAY_BUFFER, b.nodePositions, gl.DYNAMIC_DRAW);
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

    // VAO Hubs instanciados (Quads ordenados back-to-front sin conflictos de Z-buffer)
    this.hubPosArr = new Float32Array(H * 3);
    this.hubMetaArr = new Float32Array(H * 4);
    this.hubStateArr = new Float32Array(H * 4);
    this.hubSortedPosArr = new Float32Array(H * 3);
    this.hubSortedMetaArr = new Float32Array(H * 4);
    this.hubSortedStateArr = new Float32Array(H * 4);
    for (let h = 0; h < H; h++) {
      const idx = this.hubIndices[h]!;
      const h4 = h * 4;
      this.hubMetaArr[h4] = b.nodeRadii[idx]!;
      this.hubMetaArr[h4 + 1] = b.nodeClusterIds[idx]!;
      this.hubMetaArr[h4 + 2] = b.nodeAuxFlags[idx] ?? 0;
      this.hubMetaArr[h4 + 3] = b.nodeFlags[idx]!;

      this.hubStateArr[h4] = b.nodeFocusState[idx] ?? 1.0;
      this.hubStateArr[h4 + 1] = b.nodeRecency[idx] ?? 0.5;
      this.hubStateArr[h4 + 2] = b.nodeBridgeScore[idx] ?? 0;
      this.hubStateArr[h4 + 3] = b.nodeInfoDensity[idx] ?? 0.35;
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

    gl.bindVertexArray(null);
    this.syncDynamicBuffers(b);
  }

  public syncDynamicBuffers(buffers: GraphSimulationBuffers): void {
    const gl = this.gl;
    if (!gl || this.contextLost) return;

    const E = buffers.edgeCount;
    const pos = buffers.nodePositions;
    const eSrc = buffers.edgeSources;
    const eDst = buffers.edgeTargets;

    if (this.edgeP0Arr.length !== E * 3) return;

    for (let e = 0; e < E; e++) {
      const s3 = eSrc[e]! * 3;
      const t3 = eDst[e]! * 3;
      const e3 = e * 3;
      this.edgeP0Arr[e3] = pos[s3]!;
      this.edgeP0Arr[e3 + 1] = pos[s3 + 1]!;
      this.edgeP0Arr[e3 + 2] = pos[s3 + 2]!;
      this.edgeP1Arr[e3] = pos[t3]!;
      this.edgeP1Arr[e3 + 1] = pos[t3 + 1]!;
      this.edgeP1Arr[e3 + 2] = pos[t3 + 2]!;
    }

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

    if (buffers.edgeControlPoints.length === E * 3) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufEdgePc);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, buffers.edgeControlPoints);
    }

    if (this.hubIndices.length > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufHubPos);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.hubPosArr);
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
      this.ptsMetaArr[i4 + 1] = buffers.nodeClusterIds[i]!;
      this.ptsMetaArr[i4 + 2] = buffers.nodeWeights[i]!;
      this.ptsMetaArr[i4 + 3] = buffers.nodeFlags[i]!;

      this.ptsStateArr[i4] = buffers.nodeFocusState[i]!;
      this.ptsStateArr[i4 + 1] = buffers.nodeRecency[i]!;
      this.ptsStateArr[i4 + 2] = buffers.nodeBridgeScore[i]!;
      this.ptsStateArr[i4 + 3] = buffers.nodeInfoDensity[i]!;
    }

    for (let e = 0; e < E; e++) {
      const s = buffers.edgeSources[e]!;
      const t = buffers.edgeTargets[e]!;
      const e4 = e * 4;
      this.edgeMetaArr[e4 + 1] = buffers.nodeClusterIds[s]!;
      this.edgeMetaArr[e4 + 2] = buffers.nodeClusterIds[t]!;

      this.edgeStateArr[e4] = buffers.edgeFocusState[e * 2]!;
      this.edgeStateArr[e4 + 1] = buffers.edgeFocusState[e * 2 + 1]!;

      this.edgeLensArr[e4] = buffers.nodeBridgeScore[s]!;
      this.edgeLensArr[e4 + 1] = buffers.nodeBridgeScore[t]!;
    }

    for (let h = 0; h < this.hubIndices.length; h++) {
      const idx = this.hubIndices[h]!;
      const h4 = h * 4;
      this.hubMetaArr[h4] = buffers.nodeRadii[idx]!;
      this.hubMetaArr[h4 + 1] = buffers.nodeClusterIds[idx]!;
      this.hubMetaArr[h4 + 2] = buffers.nodeAuxFlags[idx]!;
      this.hubMetaArr[h4 + 3] = buffers.nodeFlags[idx]!;

      this.hubStateArr[h4] = buffers.nodeFocusState[idx]!;
      this.hubStateArr[h4 + 1] = buffers.nodeRecency[idx]!;
      this.hubStateArr[h4 + 2] = buffers.nodeBridgeScore[idx]!;
      this.hubStateArr[h4 + 3] = buffers.nodeInfoDensity[idx]!;
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufPtsMeta);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.ptsMetaArr);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufPtsState);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.ptsStateArr);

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
    }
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

    this.populateClusterUniforms(ds, filters, theme);

    const sphereStyle = theme.sphereStyle ?? 0;
    const nodeSizeScale = theme.nodeSizeScale ?? 1.0;
    const hubScale = theme.hubScale ?? 1.0;
    const idleBright = theme.restBrightness ?? 0.38;
    const colorInt = theme.colorSaturation ?? 1.18;
    const opacity = theme.opacity ?? 0.88;
    const fogDensity = theme.fogDensity ?? 0.42;
    const coreGradient = theme.coreGradient ?? 0.78;
    const paletteMode: ColorPaletteMode = theme.colorPalette ?? 'cosmic';
    const noPastel = paletteMode === 'oklch' || paletteMode === 'stellar' ? 0.0 : 1.0;
    const breathAmp = theme.breathingAmplitude;
    const lodDebug = theme.lodDebug ? 1.0 : 0.0;
    const injectPulse = theme.injectPulse ?? 0.0;
    const lensMode = LENS_INDEX[filters.lensMode ?? 'topics'];
    const additive = theme.useAdditiveBlending ? 1.0 : 0.0;
    const pulses = filters.showSynapticPulses ? 1.0 : 0.0;

    const hasPriorityOverlay =
      filters.focusNodeIndex !== null ||
      Boolean(filters.roiMode) ||
      Boolean(filters.radarMode) ||
      (filters.relationFilter !== undefined && filters.relationFilter !== 'all') ||
      (filters.pathNodeIndices !== undefined && filters.pathNodeIndices.length >= 2);
    const edgeDensity = filters.edgeBudget ?? 1.0;
    const edgeBudget = hasPriorityOverlay
      ? ds.buffers.edgeCount
      : Math.max(0, Math.floor(ds.buffers.edgeCount * edgeDensity));
    this.lastVisibleEdges = edgeBudget;

    if (this.hdrSupported && !this.hdrReady && this.pixelWidth > 0 && this.pixelHeight > 0) {
      this.ensureHdrTarget(this.pixelWidth, this.pixelHeight);
    }
    const useHdrPass = this.hdrReady && this.progTone !== null;
    if (useHdrPass) {
      this.ensureHdrTarget(this.pixelWidth, this.pixelHeight);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.hdrFbo);
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    gl.viewport(0, 0, this.pixelWidth, this.pixelHeight);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    let drawCalls = 0;

    // 1. Fibras Bézier instanciadas como cintas de alta resolución (16 segmentos + cobertura analítica)
    if (edgeBudget > 0 && this.progEdge) {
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
      gl.uniform1f(this.uEdge.uEdgeWidth!, theme.edgeWidth ?? 0.95);
      gl.uniform1f(this.uEdge.uEdgeHierarchy!, theme.edgeHierarchy ?? 0.72);
      gl.uniform1f(this.uEdge.uEdgeColorVar!, theme.edgeColorVar ?? 0.45);
      gl.uniform1f(this.uEdge.uEdgeDensity!, edgeDensity);
      gl.uniform1f(this.uEdge.uHdrMode!, useHdrPass ? 1.0 : 0.0);
      gl.uniform1f(this.uEdge.uCoreGradient!, coreGradient);
      gl.uniform1f(this.uEdge.uNoPastel!, noPastel);
      gl.uniform1i(this.uEdge.uLensMode!, lensMode);
      gl.uniform3fv(this.uEdge.uClusterColor!, this.clusterColorUniform);
      gl.uniform3fv(this.uEdge.uClusterCentroid!, this.clusterCentroidUniform);
      gl.uniform1fv(this.uEdge.uClusterVisible!, this.clusterVisibleUniform);

      gl.bindVertexArray(this.vaoEdge);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, EDGE_BEZIER_VERTS, edgeBudget);
      drawCalls++;
    }

    // 2. Nodos bulk (gl.POINTS + MatCap 2×2 + 3 capas LOD)
    if (ds.buffers.nodeCount > 0 && this.progPts) {
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.enable(gl.BLEND);
      if (sphereStyle === 1 || sphereStyle === 6) {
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
      gl.uniform1i(this.uPts.uSphereStyle!, sphereStyle);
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

    // 3. Hubs instanciados ordenados back-to-front (painter's order sin depthMask -> cero mordidas ni Z-fighting)
    if (
      this.hubIndices.length > 0 &&
      this.progHub &&
      (sphereStyle === 0 || sphereStyle === 3 || sphereStyle === 4 || sphereStyle === 5 || sphereStyle === 6)
    ) {
      this.sortAndUploadHubsBackToFront(gl);

      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.enable(gl.BLEND);
      if (sphereStyle === 6) {
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      } else {
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      }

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
      gl.uniform1i(this.uHub.uSphereStyle!, sphereStyle);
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
      this.focusCenterScratch[0] = ds.buffers.nodePositions[idx3]!;
      this.focusCenterScratch[1] = ds.buffers.nodePositions[idx3 + 1]!;
      this.focusCenterScratch[2] = ds.buffers.nodePositions[idx3 + 2]!;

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

    // 5. Pase HDR Tone Mapping (compresión suave de núcleos de convergencia preservando color y nitidez)
    if (useHdrPass && this.progTone && this.hdrTex) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.pixelWidth, this.pixelHeight);
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.disable(gl.BLEND);

      gl.useProgram(this.progTone);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.hdrTex);
      gl.uniform1i(this.uTone.uHdrTex!, 0);
      gl.uniform1f(this.uTone.uCoreSoften!, theme.hdrCoreSoften ?? 1.05);
      gl.uniform1f(this.uTone.uHdrGain!, 1.38);
      gl.uniform1f(this.uTone.uNoPastel!, noPastel);

      gl.bindVertexArray(this.vaoTone);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      drawCalls++;
    }

    gl.bindVertexArray(null);
    this.lastDrawCalls = drawCalls;
  }

  /**
   * Ordena los hubs por profundidad en espacio de vista (más lejano primero -> más cercano al final)
   * usando insertion sort in-place Zero-GC (O(H) cuando la cámara rota suavemente) para eliminar
   * 100% de las mordidas circulares de Z-buffer y el parpadeo entre anillos translúcidos.
   */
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
      // viewPos.z es negativo frente a la cámara: más negativo = más lejano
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
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufHubPos);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, sPos);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufHubMeta);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, sMeta);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufHubState);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, sState);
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
        this.bufEdgeP0,
        this.bufEdgeP1,
        this.bufEdgePc,
        this.bufEdgeMeta,
        this.bufEdgeState,
        this.bufEdgeLens,
        this.bufPtsPos,
        this.bufPtsMeta,
        this.bufPtsState,
        this.bufHubCorner,
        this.bufHubPos,
        this.bufHubMeta,
        this.bufHubState,
        this.bufWire,
      ];
      for (const b of bufs) {
        if (b) gl.deleteBuffer(b);
      }
      if (this.vaoEdge) gl.deleteVertexArray(this.vaoEdge);
      if (this.vaoPts) gl.deleteVertexArray(this.vaoPts);
      if (this.vaoHub) gl.deleteVertexArray(this.vaoHub);
      if (this.vaoWire) gl.deleteVertexArray(this.vaoWire);
      if (this.vaoTone) gl.deleteVertexArray(this.vaoTone);
      if (this.hdrFbo) gl.deleteFramebuffer(this.hdrFbo);
      if (this.hdrTex) gl.deleteTexture(this.hdrTex);
      if (this.hdrDepth) gl.deleteRenderbuffer(this.hdrDepth);
      if (this.matcapTex) gl.deleteTexture(this.matcapTex);
      if (this.progEdge) gl.deleteProgram(this.progEdge);
      if (this.progPts) gl.deleteProgram(this.progPts);
      if (this.progHub) gl.deleteProgram(this.progHub);
      if (this.progWire) gl.deleteProgram(this.progWire);
      if (this.progTone) gl.deleteProgram(this.progTone);
    }

    this.gl = null;
    this.canvas = null;
    this.dataset = null;
  }

  private populateClusterUniforms(
    ds: GraphDataset,
    filters: GraphFilterState,
    theme: GraphThemeConfig,
  ): void {
    this.clusterColorUniform.fill(0.45);
    this.clusterVisibleUniform.fill(1.0);
    this.clusterCentroidUniform.fill(0.0);

    const b = ds.buffers;
    const paletteMode: ColorPaletteMode = theme.colorPalette ?? 'cosmic';
    const overrideHex =
      paletteMode === 'cosmic'
        ? COSMIC_PALETTE_HEX
        : paletteMode === 'metallic'
          ? METALLIC_PALETTE_HEX
          : paletteMode === 'stellar'
            ? STELLAR_PALETTE_HEX
            : null;

    const copyCentroids = Math.min(16 * 3, b.clusterCentroids.length);
    for (let i = 0; i < copyCentroids; i++) {
      this.clusterCentroidUniform[i] = b.clusterCentroids[i]!;
    }

    if (overrideHex) {
      for (let k = 0; k < 15; k++) {
        const rgb = hexToRgbNormalized(overrideHex[k % overrideHex.length]!);
        this.clusterColorUniform[k * 3] = rgb[0];
        this.clusterColorUniform[k * 3 + 1] = rgb[1];
        this.clusterColorUniform[k * 3 + 2] = rgb[2];
      }
      this.clusterColorUniform[15 * 3] = paletteMode === 'metallic' ? 0.62 : paletteMode === 'stellar' ? 0.56 : 0.42;
      this.clusterColorUniform[15 * 3 + 1] = paletteMode === 'metallic' ? 0.72 : paletteMode === 'stellar' ? 0.78 : 0.68;
      this.clusterColorUniform[15 * 3 + 2] = paletteMode === 'metallic' ? 0.84 : paletteMode === 'stellar' ? 0.98 : 0.88;
    } else {
      const copyLen = Math.min(16 * 3, b.clusterColorsRgb.length);
      for (let i = 0; i < copyLen; i++) {
        this.clusterColorUniform[i] = b.clusterColorsRgb[i]!;
      }
      if (b.clusterColorsRgb.length < 16 * 3) {
        this.clusterColorUniform[15 * 3] = 0.56;
        this.clusterColorUniform[15 * 3 + 1] = 0.78;
        this.clusterColorUniform[15 * 3 + 2] = 0.96;
      }
    }

    const enabledSet = filters.enabledClusterIds ? new Set(filters.enabledClusterIds) : null;
    for (let k = 0; k < ds.clusters.length && k < 16; k++) {
      const c = ds.clusters[k];
      if (!c) continue;
      if (!overrideHex) {
        this.clusterColorUniform[k * 3] = c.colorRgb[0];
        this.clusterColorUniform[k * 3 + 1] = c.colorRgb[1];
        this.clusterColorUniform[k * 3 + 2] = c.colorRgb[2];
      }
      const isEnabled =
        c.enabled !== false && (enabledSet === null || enabledSet.has(c.id));
      this.clusterVisibleUniform[k] = isEnabled ? 1.0 : 0.0;
    }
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

    // Habilitar framebuffer HDR RGBA16F si la GPU/WebView lo soporta (fallback limpio si no)
    const extFloat = gl.getExtension('EXT_color_buffer_float');
    const extHalf = gl.getExtension('EXT_color_buffer_half_float');
    this.hdrSupported = Boolean(extFloat || extHalf);
    this.hdrReady = false;
    this.hdrFbo = null;
    this.hdrTex = null;
    this.hdrDepth = null;
    this.vaoTone = gl.createVertexArray();

    this.uEdge = this.lookupUniforms(gl, this.progEdge, [
      'uViewProj', 'uCamPos', 'uViewportSize', 'uTime', 'uBreathAmp', 'uCurvature', 'uMinWeight',
      'uIdleBright', 'uColorInt', 'uOpacity', 'uPulses', 'uFogDensity', 'uAdditiveMode',
      'uEdgeWidth', 'uEdgeHierarchy', 'uEdgeColorVar', 'uEdgeDensity', 'uHdrMode',
      'uCoreGradient', 'uNoPastel',
      'uLensMode', 'uClusterColor', 'uClusterCentroid', 'uClusterVisible',
    ]);
    this.uTone = this.lookupUniforms(gl, this.progTone, ['uHdrTex', 'uCoreSoften', 'uHdrGain', 'uNoPastel']);
    this.uPts = this.lookupUniforms(gl, this.progPts, [
      'uViewProj', 'uCamPos', 'uTime', 'uBreathAmp', 'uViewportH', 'uGlobalSize',
      'uHubScale', 'uFogDensity', 'uCoreGradient', 'uNoPastel', 'uSphereStyle', 'uLensMode', 'uMatCap',
      'uIdleBright', 'uColorInt', 'uOpacity', 'uLodDebug', 'uClusterColor', 'uClusterCentroid', 'uClusterVisible',
    ]);
    this.uHub = this.lookupUniforms(gl, this.progHub, [
      'uView', 'uProj', 'uCamPos', 'uTime', 'uBreathAmp', 'uGlobalSize',
      'uHubScale', 'uFogDensity', 'uInjectPulse', 'uSphereStyle', 'uLensMode', 'uMatCap',
      'uIdleBright', 'uColorInt', 'uOpacity', 'uLodDebug', 'uClusterColor', 'uClusterVisible',
    ]);
    this.uWire = this.lookupUniforms(gl, this.progWire, ['uViewProj', 'uCenter', 'uRadius']);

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
    this.bufEdgeT = gl.createBuffer();
    this.bufEdgeP0 = gl.createBuffer();
    this.bufEdgeP1 = gl.createBuffer();
    this.bufEdgePc = gl.createBuffer();
    this.bufEdgeMeta = gl.createBuffer();
    this.bufEdgeState = gl.createBuffer();
    this.bufEdgeLens = gl.createBuffer();

    this.vaoPts = gl.createVertexArray();
    this.bufPtsPos = gl.createBuffer();
    this.bufPtsMeta = gl.createBuffer();
    this.bufPtsState = gl.createBuffer();

    this.vaoHub = gl.createVertexArray();
    this.bufHubCorner = gl.createBuffer();
    this.bufHubPos = gl.createBuffer();
    this.bufHubMeta = gl.createBuffer();
    this.bufHubState = gl.createBuffer();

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
