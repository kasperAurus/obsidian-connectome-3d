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

function clamp01(x: number): number {
  return Math.max(0, Math.min(1, x));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / Math.max(1e-8, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/** Soft-knee del bright-pass: 0 bajo T, 1 a partir de T+0.25. */
export function bloomSoftKneeWeight(luma: number, threshold: number): number {
  const T = Math.max(0, threshold);
  return smoothstep(T, T + 0.25, luma);
}

/** Suma el bloom al HDR antes de la compresión de pico. `uBloom = 0` deja el HDR intacto. */
export function composeBloomedHdr(hdr: number, bloom: number, uBloom: number): number {
  return Math.max(0, hdr) + Math.max(0, bloom) * Math.max(0, uBloom) * 0.9;
}

/** Compresión de pico del pase de tonemap (idéntica al shader). Acotada a 0.985. */
export function tonemapPeak(hdrPeak: number, hdrGain = 1.38, coreSoften = 1.05): number {
  const peak = Math.max(0, hdrPeak);
  if (peak <= 0.0001) return 0;
  const x = peak * hdrGain;
  const soft = x / (1.0 + Math.pow(x, 0.86) * Math.max(0.05, coreSoften));
  const logDetail = Math.log(1.0 + x * 0.55) / (Math.log(1.0 + x * 0.55) + 1.55);
  const mixed = soft + (logDetail - soft) * (0.32 * smoothstep(0.75, 5.5, x));
  return Math.max(0, Math.min(0.985, mixed));
}

/** `depthT` atmosférico: 0 en el plano focal, crece detrás de la cámara. */
export function depthAttenuationT(dist: number, dRef: number, uDepthAtten: number): number {
  const atten = Math.max(0, uDepthAtten);
  return 1 - Math.exp(-Math.max(0, dist - dRef) * 0.0035 * atten);
}

/** Multiplicador de brillo Z: 1 en el plano focal. */
export function depthBrightnessFactor(dist: number, dRef: number, uDepthAtten: number): number {
  return 1 - 0.35 * depthAttenuationT(dist, dRef, uDepthAtten);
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
