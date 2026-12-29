import type { GraphThemeConfig, RgbTuple, VisualThemeId } from '../types';
import { isNonPastelRgb } from './hdr';

export type { VisualThemeId };

export interface BlackHoleThemeConfig {
  id: 'blackhole';
  coreRgb: RgbTuple;
  haloIntensity: number;
  depthBias: number;
  renderOrder: readonly ['threads', 'halos', 'cores', 'hubs'];
  depthWriteCores: true;
  depthWriteHalos: false;
  depthTestThreads: true;
}

const COSMIC_PALETTE: readonly RgbTuple[] = [
  [0.08, 0.78, 0.98],
  [0.92, 0.18, 0.62],
  [0.98, 0.52, 0.08],
  [0.18, 0.92, 0.72],
  [0.98, 0.22, 0.28],
  [0.98, 0.82, 0.12],
  [0.38, 0.42, 0.98],
  [0.12, 0.86, 0.38],
  [0.72, 0.22, 0.98],
  [0.98, 0.38, 0.18],
  [0.08, 0.62, 0.92],
  [0.86, 0.12, 0.42],
  [0.22, 0.78, 0.98],
  [0.98, 0.68, 0.08],
  [0.48, 0.18, 0.92],
  [0.42, 0.78, 0.98],
];

const METALLIC_PALETTE: readonly RgbTuple[] = [
  [0.18, 0.52, 0.86],
  [0.92, 0.62, 0.12],
  [0.86, 0.36, 0.10],
  [0.22, 0.70, 0.78],
  [0.94, 0.74, 0.16],
  [0.28, 0.46, 0.82],
  [0.88, 0.42, 0.14],
  [0.16, 0.62, 0.72],
  [0.90, 0.54, 0.10],
  [0.24, 0.58, 0.88],
  [0.84, 0.38, 0.12],
  [0.20, 0.68, 0.80],
  [0.92, 0.68, 0.14],
  [0.26, 0.50, 0.84],
  [0.86, 0.40, 0.12],
  [0.34, 0.64, 0.86],
];

const BLACKHOLE_PALETTE: readonly RgbTuple[] = [
  [0.12, 0.86, 0.98],
  [0.98, 0.28, 0.72],
  [0.98, 0.62, 0.10],
  [0.22, 0.98, 0.62],
  [0.98, 0.24, 0.32],
  [0.98, 0.88, 0.18],
  [0.42, 0.48, 0.98],
  [0.18, 0.92, 0.42],
  [0.78, 0.28, 0.98],
  [0.98, 0.42, 0.16],
  [0.10, 0.70, 0.98],
  [0.92, 0.16, 0.48],
  [0.28, 0.82, 0.98],
  [0.98, 0.74, 0.12],
  [0.56, 0.22, 0.98],
  [0.55, 0.86, 0.98],
];

const BLACK_HOLE_THEME: BlackHoleThemeConfig = {
  id: 'blackhole',
  coreRgb: [0.018, 0.02, 0.028],
  haloIntensity: 1.35,
  depthBias: 0.00085,
  renderOrder: ['threads', 'halos', 'cores', 'hubs'],
  depthWriteCores: true,
  depthWriteHalos: false,
  depthTestThreads: true,
};

export function getVisualPalette(theme: VisualThemeId): RgbTuple[] {
  const src =
    theme === 'cosmic'
      ? COSMIC_PALETTE
      : theme === 'metallic'
        ? METALLIC_PALETTE
        : theme === 'blackhole'
          ? BLACKHOLE_PALETTE
          : COSMIC_PALETTE;
  return src.map((c) => [c[0], c[1], c[2]] as RgbTuple);
}

export function applyVisualPalette(targetRgb: Float32Array, theme: VisualThemeId): void {
  if (theme === 'obsidian') return;
  const palette = getVisualPalette(theme);
  const slots = Math.min(16, palette.length, Math.floor(targetRgb.length / 3));
  for (let i = 0; i < slots; i++) {
    const c = palette[i]!;
    targetRgb[i * 3] = c[0];
    targetRgb[i * 3 + 1] = c[1];
    targetRgb[i * 3 + 2] = c[2];
  }
}

export function getBlackHoleThemeConfig(): BlackHoleThemeConfig {
  return BLACK_HOLE_THEME;
}

export function visualThemeIndex(theme: VisualThemeId | undefined): number {
  if (theme === 'cosmic') return 1;
  if (theme === 'metallic') return 2;
  if (theme === 'blackhole') return 3;
  return 0;
}

export function assertPaletteNonPastel(theme: VisualThemeId): boolean {
  if (theme === 'obsidian') return true;
  const palette = getVisualPalette(theme);
  for (let i = 0; i < 15; i++) {
    if (!isNonPastelRgb(palette[i]!)) return false;
  }
  return true;
}

export function resolveThemePalette(
  theme: GraphThemeConfig,
  fallbackRgb: Float32Array,
): Float32Array {
  const id = theme.visualTheme ?? 'obsidian';
  if (id === 'obsidian') return fallbackRgb;
  const out = new Float32Array(fallbackRgb.length);
  out.set(fallbackRgb);
  applyVisualPalette(out, id);
  return out;
}
