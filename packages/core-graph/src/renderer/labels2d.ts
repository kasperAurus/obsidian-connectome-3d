import { projectWorldToScreen } from '../math/mat4';
import {
  NodeFlag,
  type CameraState,
  type GraphDataset,
  type GraphFilterState,
} from '../types';

export type SemanticZoomTier = 'Macro' | 'Meso' | 'Micro';

export interface PlacedRect {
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
  isHub: boolean;
  hubR: number;
}

interface TrackedLabel {
  key: string;
  idx: number;
  isCluster: boolean;
  clusterK: number;
  text: string;
  slot: number;
  ox: number;
  oy: number;
  w: number;
  h: number;
  isPath: boolean;
  isSel: boolean;
  miss: number;
  colorHex: string;
}

/** 8 ranuras orbitales alrededor del nodo (dx, dy) en px CSS. */
export const LABEL_ORBIT_SLOTS: ReadonlyArray<readonly [number, number]> = [
  [0, -14],
  [0, 16],
  [20, -8],
  [-20, -8],
  [18, 12],
  [-18, 12],
  [24, 0],
  [-24, 0],
];

const LAYOUT_INTERVAL_MS = 66;
const HYSTERESIS_MISS = 3;
const HASH_CELL = 28;

function srgbToLinear(c: number): number {
  const x = Math.max(0, Math.min(1, c));
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

/** Luminancia relativa sRGB (APCA usa Y lineal aproximada). */
export function relativeLuminanceSrgb(r: number, g: number, b: number): number {
  return 0.2126729 * srgbToLinear(r) + 0.7151522 * srgbToLinear(g) + 0.072175 * srgbToLinear(b);
}

/**
 * Contraste APCA-inspirado ligero (Lc aproximado, signo = polaridad).
 * Texto claro sobre fondo oscuro → Lc positivo alto.
 */
export function apcaContrast(textY: number, bgY: number): number {
  const txt = Math.max(0, Math.min(1.1, textY));
  const bg = Math.max(0, Math.min(1.1, bgY));
  const blkThrs = 0.022;
  const blkClmp = 1.414;
  let yTxt = txt;
  let yBg = bg;
  if (yTxt < blkThrs) yTxt += Math.pow(blkThrs - yTxt, blkClmp);
  if (yBg < blkThrs) yBg += Math.pow(blkThrs - yBg, blkClmp);
  if (Math.abs(yBg - yTxt) < 0.0005) return 0;
  if (yBg > yTxt) {
    const sapc = (Math.pow(yBg, 0.56) - Math.pow(yTxt, 0.57)) * 1.14;
    return sapc < 0.001 ? 0 : (sapc - 0.027) * 100;
  }
  const sapc = (Math.pow(yBg, 0.65) - Math.pow(yTxt, 0.62)) * 1.14;
  return sapc > -0.001 ? 0 : (sapc + 0.027) * 100;
}

export interface LabelInk {
  text: string;
  scrim: string;
  lc: number;
}

/** Elige tinta y scrim para que |Lc| se mantenga legible sobre hubs HDR o vacío. */
export function pickLabelInk(bgRgb: readonly [number, number, number], emphasis: boolean): LabelInk {
  const bgY = relativeLuminanceSrgb(bgRgb[0], bgRgb[1], bgRgb[2]);
  const lightText: [number, number, number] = emphasis ? [1, 1, 1] : [0.89, 0.91, 0.94];
  const darkText: [number, number, number] = [0.06, 0.07, 0.1];
  const lightY = relativeLuminanceSrgb(lightText[0], lightText[1], lightText[2]);
  const darkY = relativeLuminanceSrgb(darkText[0], darkText[1], darkText[2]);
  const lcLight = apcaContrast(lightY, bgY);
  const lcDark = apcaContrast(darkY, bgY);
  const useLight = Math.abs(lcLight) >= Math.abs(lcDark);
  const lc = useLight ? lcLight : lcDark;
  if (useLight) {
    const scrimA = bgY > 0.35 ? 0.82 : 0.72;
    return {
      text: emphasis ? '#ffffff' : '#e2e8f0',
      scrim: `rgba(3, 5, 10, ${scrimA.toFixed(2)})`,
      lc,
    };
  }
  return {
    text: '#0b1220',
    scrim: 'rgba(236, 242, 250, 0.86)',
    lc,
  };
}

export class SpatialHashGrid {
  private readonly cell: number;
  private readonly buckets = new Map<number, PlacedRect[]>();

  constructor(cellSize = HASH_CELL) {
    this.cell = Math.max(8, cellSize);
  }

  public clear(): void {
    this.buckets.clear();
  }

  private key(cx: number, cy: number): number {
    return ((cx + 4096) << 16) ^ (cy + 4096);
  }

  public insert(rect: PlacedRect): void {
    const x0 = Math.floor((rect.x - rect.w * 0.5) / this.cell);
    const y0 = Math.floor((rect.y - rect.h * 0.5) / this.cell);
    const x1 = Math.floor((rect.x + rect.w * 0.5) / this.cell);
    const y1 = Math.floor((rect.y + rect.h * 0.5) / this.cell);
    for (let cy = y0; cy <= y1; cy++) {
      for (let cx = x0; cx <= x1; cx++) {
        const k = this.key(cx, cy);
        let list = this.buckets.get(k);
        if (!list) {
          list = [];
          this.buckets.set(k, list);
        }
        list.push(rect);
      }
    }
  }

  public collides(x: number, y: number, w: number, h: number): boolean {
    const x0 = Math.floor((x - w * 0.5) / this.cell);
    const y0 = Math.floor((y - h * 0.5) / this.cell);
    const x1 = Math.floor((x + w * 0.5) / this.cell);
    const y1 = Math.floor((y + h * 0.5) / this.cell);
    const seen = new Set<PlacedRect>();
    for (let cy = y0; cy <= y1; cy++) {
      for (let cx = x0; cx <= x1; cx++) {
        const list = this.buckets.get(this.key(cx, cy));
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const b = list[i]!;
          if (seen.has(b)) continue;
          seen.add(b);
          if (Math.abs(x - b.x) < (w + b.w) * 0.52 && Math.abs(y - b.y) < (h + b.h) * 0.65) {
            return true;
          }
        }
      }
    }
    return false;
  }
}

export interface SlotPick {
  slot: number;
  x: number;
  y: number;
}

/**
 * Elige la primera ranura orbital libre. Si `preferSlot` sigue libre, la conserva (histéresis).
 */
export function pickOrbitalSlot(
  sx: number,
  sy: number,
  w: number,
  h: number,
  grid: SpatialHashGrid,
  preferSlot = -1,
): SlotPick | null {
  if (preferSlot >= 0 && preferSlot < LABEL_ORBIT_SLOTS.length) {
    const [dx, dy] = LABEL_ORBIT_SLOTS[preferSlot]!;
    const x = sx + dx;
    const y = sy + dy;
    if (!grid.collides(x, y, w, h)) return { slot: preferSlot, x, y };
  }
  for (let s = 0; s < LABEL_ORBIT_SLOTS.length; s++) {
    if (s === preferSlot) continue;
    const [dx, dy] = LABEL_ORBIT_SLOTS[s]!;
    const x = sx + dx;
    const y = sy + dy;
    if (!grid.collides(x, y, w, h)) return { slot: s, x, y };
  }
  return null;
}

/**
 * Capa de etiquetas semánticas sobre `<canvas>` 2D.
 * Layout ~15 Hz; seguimiento de proyección cada frame.
 */
export class SemanticLabelOverlay {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly projScratch = new Float32Array(4);
  private widthCss = 1;
  private heightCss = 1;
  private lastLayoutMs = 0;
  private hadLabels = false;
  private currentTier: SemanticZoomTier = 'Macro';
  private readonly tracked = new Map<string, TrackedLabel>();
  private readonly grid = new SpatialHashGrid(HASH_CELL);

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
    this.tracked.clear();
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

    const needLayout = nowMs - this.lastLayoutMs >= LAYOUT_INTERVAL_MS || this.tracked.size === 0;
    if (needLayout) {
      this.lastLayoutMs = nowMs;
      this.layoutLabels(dataset, camera, filters, viewProj, zoomTier, lodScale);
    }

    this.drawTracked(dataset, viewProj);
    this.hadLabels = this.tracked.size > 0;
    return zoomTier;
  }

  private layoutLabels(
    dataset: GraphDataset,
    camera: CameraState,
    filters: GraphFilterState,
    viewProj: Float32Array,
    zoomTier: SemanticZoomTier,
    lodScale: number,
  ): void {
    const ctx = this.ctx!;
    const viewW = this.widthCss;
    const viewH = this.heightCss;
    const { clusters, nodes, buffers } = dataset;
    const pos = dataset.visualPositions && dataset.visualPositions.length === buffers.nodePositions.length
      ? dataset.visualPositions
      : buffers.nodePositions;
    const nf = buffers.nodeFocusState;
    const flags = buffers.nodeFlags;
    const bridge = buffers.nodeBridgeScore;
    const p = this.projScratch;
    const grid = this.grid;
    grid.clear();

    const nextKeys = new Set<string>();

    ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif';

    if (zoomTier !== 'Micro' || filters.roiMode) {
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
        if (!projectWorldToScreen(viewProj, cx, cy, cz, viewW, viewH, p)) continue;
        const sx = p[0]!;
        const sy = p[1]!;
        if (sx < 18 || sx > viewW - 18 || sy < 36 || sy > viewH - 24) continue;
        const w = ctx.measureText(c.label).width + 14;
        const h = 18;
        const key = `c:${k}`;
        const prev = this.tracked.get(key);
        const pick = pickOrbitalSlot(sx, sy, w, h, grid, prev?.slot ?? -1);
        const lx = pick ? pick.x : sx;
        const ly = pick ? pick.y : sy;
        if (!pick && zoomTier !== 'Macro') continue;
        if (!pick && zoomTier === 'Macro' && grid.collides(sx, sy, w * 0.72, 14)) continue;
        grid.insert({ x: lx, y: ly, w, h });
        nextKeys.add(key);
        this.tracked.set(key, {
          key,
          idx: -1,
          isCluster: true,
          clusterK: k,
          text: c.label,
          slot: pick?.slot ?? 0,
          ox: lx - sx,
          oy: ly - sy,
          w,
          h,
          isPath: false,
          isSel: false,
          miss: 0,
          colorHex: c.colorHex,
        });
      }
    }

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

      const hubR = isHub ? Math.max(10, (buffers.nodeRadii[i] ?? 2) * 3.2) : 0;
      if (isHub) {
        grid.insert({ x: sx, y: sy, w: hubR * 2, h: hubR * 2 });
      }

      const prio =
        (isPath ? 2000 : 0) +
        (isSel ? 1500 : 0) +
        (f > 1.8 ? 400 : 0) +
        (isHub ? 140 : 0) +
        (isTag ? 90 : 0) -
        d;
      candidates.push({ prio, idx: i, sx, sy, isPath, isHub, hubR });
    }

    candidates.sort((a, b) => b.prio - a.prio);

    ctx.font = '500 10.5px -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif';
    const budget = zoomTier === 'Macro' ? Math.max(maxLabels, clusters.length + 8) : maxLabels;
    let placedNodes = 0;
    for (let c = 0; c < candidates.length && placedNodes < budget; c++) {
      const item = candidates[c]!;
      const text = nodes[item.idx]?.label ?? '';
      if (!text) continue;
      const w = ctx.measureText(text).width + 10;
      const h = 16;
      const key = `n:${item.idx}`;
      const prev = this.tracked.get(key);
      const pick = pickOrbitalSlot(item.sx, item.sy, w, h, grid, prev?.slot ?? -1);
      if (!pick) {
        if (prev) {
          prev.miss += 1;
          if (prev.miss < HYSTERESIS_MISS) {
            nextKeys.add(key);
            placedNodes++;
          }
        }
        continue;
      }
      grid.insert({ x: pick.x, y: pick.y, w, h });
      nextKeys.add(key);
      placedNodes++;
      this.tracked.set(key, {
        key,
        idx: item.idx,
        isCluster: false,
        clusterK: -1,
        text,
        slot: pick.slot,
        ox: pick.x - item.sx,
        oy: pick.y - item.sy,
        w,
        h,
        isPath: item.isPath,
        isSel: item.idx === selIdx,
        miss: 0,
        colorHex: '',
      });
    }

    for (const [key, lab] of this.tracked) {
      if (nextKeys.has(key)) continue;
      lab.miss += 1;
      if (lab.miss >= HYSTERESIS_MISS) this.tracked.delete(key);
    }
  }

  private drawTracked(dataset: GraphDataset, viewProj: Float32Array): void {
    const ctx = this.ctx!;
    const viewW = this.widthCss;
    const viewH = this.heightCss;
    const p = this.projScratch;
    ctx.clearRect(0, 0, viewW, viewH);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const { clusters, buffers } = dataset;
    const pos = dataset.visualPositions && dataset.visualPositions.length === buffers.nodePositions.length
      ? dataset.visualPositions
      : buffers.nodePositions;

    for (const lab of this.tracked.values()) {
      let wx = 0;
      let wy = 0;
      let wz = 0;
      if (lab.isCluster) {
        const k = lab.clusterK;
        const c = clusters[k];
        if (!c) continue;
        wx = dataset.visualCentroids && dataset.visualCentroids.length >= (k + 1) * 3
          ? dataset.visualCentroids[k * 3]!
          : c.centroid[0];
        wy = dataset.visualCentroids && dataset.visualCentroids.length >= (k + 1) * 3
          ? dataset.visualCentroids[k * 3 + 1]!
          : c.centroid[1];
        wz = dataset.visualCentroids && dataset.visualCentroids.length >= (k + 1) * 3
          ? dataset.visualCentroids[k * 3 + 2]!
          : c.centroid[2];
      } else {
        wx = pos[lab.idx * 3]!;
        wy = pos[lab.idx * 3 + 1]!;
        wz = pos[lab.idx * 3 + 2]!;
      }
      if (!projectWorldToScreen(viewProj, wx, wy, wz, viewW, viewH, p)) continue;
      const sx = p[0]! + lab.ox;
      const sy = p[1]! + lab.oy;
      if (sx < 8 || sx > viewW - 8 || sy < 8 || sy > viewH - 8) continue;

      const bg: [number, number, number] = lab.isPath || lab.isSel
        ? [0.12, 0.42, 0.62]
        : lab.isCluster
          ? [0.04, 0.06, 0.1]
          : [0.03, 0.04, 0.07];
      const ink = pickLabelInk(bg, lab.isPath || lab.isSel);
      ctx.font = lab.isCluster
        ? '600 11px -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif'
        : '500 10.5px -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif';
      ctx.fillStyle = lab.isPath
        ? 'rgba(34, 211, 238, 0.28)'
        : lab.isSel
          ? 'rgba(56, 189, 248, 0.30)'
          : ink.scrim;
      drawRoundedRect(ctx, sx - lab.w * 0.5, sy - lab.h * 0.5, lab.w, lab.h, lab.isCluster ? 9 : 6);
      ctx.fill();
      if (lab.isCluster && lab.colorHex) {
        ctx.strokeStyle = `${lab.colorHex}66`;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      ctx.fillStyle = lab.isPath || lab.isSel ? '#ffffff' : ink.text;
      ctx.fillText(lab.text, sx, sy + 0.5);
    }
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
