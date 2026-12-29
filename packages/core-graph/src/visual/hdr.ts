import type { RgbTuple } from '../types';

/** Mapeo Reinhard: comprime HDR sin recortar el núcleo cromático. */
export function reinhardToneMap(x: number, exposure = 1): number {
  const v = Math.max(0, x) * Math.max(0, exposure);
  return v / (1 + v);
}

/** Aproximación ACES (Narkowicz) acotada a [0, 1]. */
export function acesToneMap(x: number): number {
  const v = Math.max(0, x);
  const a = 2.51;
  const b = 0.03;
  const c = 2.43;
  const d = 0.59;
  const e = 0.14;
  const mapped = (v * (a * v + b)) / (v * (c * v + d) + e);
  return Math.max(0, Math.min(1, mapped));
}

/** Limita la energía aditiva RGB para evitar blobs blancos en convergencias. */
export function clampAdditiveEnergy(rgb: RgbTuple, maxEnergy = 1.05): RgbTuple {
  const r = Math.max(0, rgb[0]);
  const g = Math.max(0, rgb[1]);
  const b = Math.max(0, rgb[2]);
  const energy = r + g + b;
  if (energy <= maxEnergy || energy <= 1e-8) {
    return [r, g, b];
  }
  const scale = maxEnergy / energy;
  return [r * scale, g * scale, b * scale];
}

export function lerpRgb(a: RgbTuple, b: RgbTuple, t: number): RgbTuple {
  const u = Math.max(0, Math.min(1, t));
  return [
    a[0] + (b[0] - a[0]) * u,
    a[1] + (b[1] - a[1]) * u,
    a[2] + (b[2] - a[2]) * u,
  ];
}

/** Gradiente continuo núcleo → hilo (`t=0` núcleo, `t=1` hilo). */
export function sampleCoreToThreadGradient(core: RgbTuple, thread: RgbTuple, t: number): RgbTuple {
  return lerpRgb(core, thread, t);
}

/** Rechaza colores pastel: exige saturación alta y luminosidad contenida. */
export function isNonPastelRgb(rgb: RgbTuple): boolean {
  const r = rgb[0];
  const g = rgb[1];
  const b = rgb[2];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max < 0.34) return false;
  const sat = (max - min) / max;
  const light = (max + min) * 0.5;
  return sat >= 0.38 && light <= 0.78;
}
