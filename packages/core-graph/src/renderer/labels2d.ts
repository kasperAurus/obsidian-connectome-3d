import { projectWorldToScreen } from '../math/mat4';
import {
  NodeFlag,
  type CameraState,
  type GraphDataset,
  type GraphFilterState,
} from '../types';

export type SemanticZoomTier = 'Macro' | 'Meso' | 'Micro';

interface PlacedRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface LabelCandidate {
  prio: number;
  idx: number;
  sx: number;
  sy: number;
  isPath: boolean;
}

/**
 * Capa de etiquetas semánticas sobre `<canvas>` 2D (cero DOM masivo, ~15 Hz).
 * Escala automática en 3 niveles: Macro (campos), Meso (hubs/puentes) y Micro (notas atómicas).
 */
export class SemanticLabelOverlay {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly projScratch = new Float32Array(4);
  private widthCss = 1;
  private heightCss = 1;
  private lastDrawMs = 0;
  private hadLabels = false;
  private currentTier: SemanticZoomTier = 'Macro';

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
  }

  public getZoomTier(): SemanticZoomTier {
    return this.currentTier;
  }

  public resize(widthCss: number, heightCss: number, rawDpr = 1): void {
    this.widthCss = Math.max(1, Math.floor(widthCss));
    this.heightCss = Math.max(1, Math.floor(heightCss));
    const dpr = Math.min(rawDpr || 1, 1.5);
    const pw = Math.max(1, Math.floor(this.widthCss * dpr));
    const ph = Math.max(1, Math.floor(this.heightCss * dpr));
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
    }
    this.ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  public clear(): void {
    this.ctx?.clearRect(0, 0, this.widthCss, this.heightCss);
    this.hadLabels = false;
  }

  public render(
    dataset: GraphDataset | null,
    camera: CameraState,
    filters: GraphFilterState,
    viewProj: Float32Array,
    nowMs: number,
    layoutRadius = 260,
  ): SemanticZoomTier {
    const camDist = Math.hypot(
      camera.position[0] - camera.target[0],
      camera.position[1] - camera.target[1],
      camera.position[2] - camera.target[2],
    );
    const lodScale = Math.max(0.25, layoutRadius / 260);
    const zoomTier: SemanticZoomTier =
      camDist > 190 * lodScale ? 'Macro' : camDist > 78 * lodScale ? 'Meso' : 'Micro';
    this.currentTier = zoomTier;

    if (!this.ctx || !dataset || !filters.showLabels) {
      if (this.hadLabels) this.clear();
      return zoomTier;
    }

    // Limitar actualización a ~15 Hz (cada ~66 ms) para mantener 60 fps fluidos en iOS
    if (nowMs - this.lastDrawMs < 66) return zoomTier;
    this.lastDrawMs = nowMs;
    this.hadLabels = true;

    const ctx = this.ctx;
    const viewW = this.widthCss;
    const viewH = this.heightCss;
    ctx.clearRect(0, 0, viewW, viewH);

    const { clusters, nodes, buffers } = dataset;
    const pos = dataset.visualPositions && dataset.visualPositions.length === buffers.nodePositions.length
      ? dataset.visualPositions
      : buffers.nodePositions;
    const nf = buffers.nodeFocusState;
    const flags = buffers.nodeFlags;
    const bridge = buffers.nodeBridgeScore;
    const p = this.projScratch;

    const placed: PlacedRect[] = [];
    const collides = (x: number, y: number, w: number, h: number): boolean => {
      for (let i = 0; i < placed.length; i++) {
        const b = placed[i]!;
        if (Math.abs(x - b.x) < (w + b.w) * 0.52 && Math.abs(y - b.y) < (h + b.h) * 0.65) {
          return true;
        }
      }
      return false;
    };

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // 1. Nivel Macro y Meso: centroides de comunidades emergentes
    if (zoomTier !== 'Micro' || filters.roiMode) {
      ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif';
      const order = clusters
        .map((c, k) => ({ c, k }))
        .filter((x) => x.c && x.c.enabled !== false)
        .sort((a, b) => (b.c!.memberCount ?? 0) - (a.c!.memberCount ?? 0) || a.k - b.k);
      for (const item of order) {
        const k = item.k;
        const c = item.c!;
        if (filters.roiMode && !c.roiSelected) continue;
        const cx = dataset.visualCentroids && dataset.visualCentroids.length >= (k + 1) * 3
          ? dataset.visualCentroids[k * 3]!
          : c.centroid[0];
        const cy = dataset.visualCentroids && dataset.visualCentroids.length >= (k + 1) * 3
          ? dataset.visualCentroids[k * 3 + 1]!
          : c.centroid[1];
        const cz = dataset.visualCentroids && dataset.visualCentroids.length >= (k + 1) * 3
          ? dataset.visualCentroids[k * 3 + 2]!
          : c.centroid[2];
        if (
          !projectWorldToScreen(
            viewProj,
            cx,
            cy,
            cz,
            viewW,
            viewH,
            p,
          )
        ) {
          continue;
        }
        const sx = p[0]!;
        const sy = p[1]!;
        if (sx < 18 || sx > viewW - 18 || sy < 36 || sy > viewH - 24) continue;

        const w = ctx.measureText(c.label).width + 14;
        if (zoomTier !== 'Macro' && collides(sx, sy, w, 18)) continue;
        if (zoomTier === 'Macro' && collides(sx, sy, w * 0.72, 14)) continue;
        placed.push({ x: sx, y: sy, w, h: 18 });

        ctx.fillStyle = 'rgba(4, 7, 14, 0.72)';
        drawRoundedRect(ctx, sx - w * 0.5, sy - 9, w, 18, 9);
        ctx.fill();
        ctx.strokeStyle = `${c.colorHex}66`;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = '#e2e8f0';
        ctx.fillText(c.label, sx, sy + 0.5);
      }
    }

    // 2. Nodos jerarquizados: Pathfinder > Foco > Hubs/Puentes (Meso) > Atómicas (Micro)
    const hasPath = (filters.pathNodeIndices?.length ?? 0) >= 2;
    const selIdx = filters.focusNodeIndex;
    const lensBridges = filters.lensMode === 'bridges';
    const maxLabels = Math.max(8, filters.maxVisibleLabels);
    const candidates: LabelCandidate[] = [];

    for (let i = 0; i < buffers.nodeCount; i++) {
      const node = nodes[i];
      if (!node) continue;
      const cl = clusters[buffers.nodeClusterIds[i]!];
      if (cl && cl.enabled === false) continue;

      const f = nf[i]!;
      const isPath = f > 3.5;
      const isSel = i === selIdx;
      const isHub = ((flags[i] ?? 0) & NodeFlag.HUB) !== 0;
      const isTag = (node.label ?? '').startsWith('#') || node.ontologyClass === 'tag';

      if (!isPath && !isSel) {
        if (hasPath) continue;
        if (zoomTier === 'Macro' && f < 2.2 && !isHub && !isTag) continue;
        if (
          zoomTier === 'Meso' &&
          !isHub &&
          !(lensBridges && (bridge[i] ?? 0) > 0.35) &&
          f < 1.8
        ) {
          continue;
        }
      }

      const x = pos[i * 3]!;
      const y = pos[i * 3 + 1]!;
      const z = pos[i * 3 + 2]!;
      const d = Math.hypot(
        x - camera.position[0],
        y - camera.position[1],
        z - camera.position[2],
      );
      if (!isPath && !isSel && d > (zoomTier === 'Micro' ? 145 : zoomTier === 'Macro' ? 340 : 280) * lodScale) continue;

      if (!projectWorldToScreen(viewProj, x, y, z, viewW, viewH, p)) continue;
      const sx = p[0]!;
      const sy = p[1]!;
      if (sx < 24 || sx > viewW - 24 || sy < 46 || sy > viewH - 34) continue;

      const prio =
        (isPath ? 2000 : 0) +
        (isSel ? 1500 : 0) +
        (f > 1.8 ? 400 : 0) +
        (isHub ? 140 : 0) +
        (isTag ? 90 : 0) -
        d;
      candidates.push({ prio, idx: i, sx, sy, isPath });
    }

    candidates.sort((a, b) => b.prio - a.prio);

    ctx.font = '500 10.5px -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif';
    const budget = zoomTier === 'Macro' ? Math.max(maxLabels, clusters.length + 8) : maxLabels;
    for (let c = 0; c < candidates.length && placed.length < budget; c++) {
      const item = candidates[c]!;
      const text = nodes[item.idx]?.label ?? '';
      if (!text) continue;
      const w = ctx.measureText(text).width + 10;
      const ly = item.sy - 14;
      if (collides(item.sx, ly, w, 16)) continue;
      placed.push({ x: item.sx, y: ly, w, h: 16 });

      ctx.fillStyle = item.isPath
        ? 'rgba(34, 211, 238, 0.28)'
        : item.idx === selIdx
          ? 'rgba(56, 189, 248, 0.30)'
          : 'rgba(2, 4, 10, 0.72)';
      drawRoundedRect(ctx, item.sx - w * 0.5, ly - 8, w, 16, 6);
      ctx.fill();
      ctx.fillStyle = item.isPath || item.idx === selIdx ? '#ffffff' : '#cbd5e1';
      ctx.fillText(text, item.sx, ly + 0.5);
    }

    return zoomTier;
  }
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}
