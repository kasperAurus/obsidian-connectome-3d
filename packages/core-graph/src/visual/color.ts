import type { RgbTuple } from '../types';

/** Transferencia sRGB IEC 61966-2-1: un canal codificado → luz lineal. */
export function srgbChannelToLinear(c: number): number {
  const x = Math.max(0, c);
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

/** Transferencia sRGB IEC 61966-2-1: luz lineal → canal codificado. */
export function linearChannelToSrgb(c: number): number {
  const x = Math.max(0, c);
  return x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
}

export function srgbToLinearRgb(rgb: RgbTuple): RgbTuple {
  return [srgbChannelToLinear(rgb[0]), srgbChannelToLinear(rgb[1]), srgbChannelToLinear(rgb[2])];
}

export function linearToSrgbRgb(rgb: RgbTuple): RgbTuple {
  return [linearChannelToSrgb(rgb[0]), linearChannelToSrgb(rgb[1]), linearChannelToSrgb(rgb[2])];
}

export function srgbToLinear3(r: number, g: number, b: number, out: Float32Array, offset: number): void {
  out[offset] = srgbChannelToLinear(r);
  out[offset + 1] = srgbChannelToLinear(g);
  out[offset + 2] = srgbChannelToLinear(b);
}

/** Convierte un bloque RGB sRGB intercalado a luz lineal (in-place). */
export function linearizeSrgbBuffer(rgb: Float32Array): void {
  for (let i = 0; i + 2 < rgb.length; i += 3) {
    rgb[i] = srgbChannelToLinear(rgb[i]!);
    rgb[i + 1] = srgbChannelToLinear(rgb[i + 1]!);
    rgb[i + 2] = srgbChannelToLinear(rgb[i + 2]!);
  }
}

export function hexToSrgbRgb(hex: string): RgbTuple {
  const normalized = hex.startsWith('#') ? hex.slice(1) : hex;
  if (normalized.length === 3) {
    const r = Number.parseInt(normalized[0]! + normalized[0]!, 16);
    const g = Number.parseInt(normalized[1]! + normalized[1]!, 16);
    const b = Number.parseInt(normalized[2]! + normalized[2]!, 16);
    if ([r, g, b].some((v) => Number.isNaN(v))) return [0, 0, 0];
    return [r / 255, g / 255, b / 255];
  }
  if (normalized.length !== 6) return [0, 0, 0];
  const intValue = Number.parseInt(normalized, 16);
  if (Number.isNaN(intValue)) return [0, 0, 0];
  return [
    ((intValue >> 16) & 0xff) / 255,
    ((intValue >> 8) & 0xff) / 255,
    (intValue & 0xff) / 255,
  ];
}

export function hexToLinearRgb(hex: string): RgbTuple {
  return srgbToLinearRgb(hexToSrgbRgb(hex));
}

export type OklabTuple = [number, number, number];
export type OklchTuple = [number, number, number];

function cbrt(x: number): number {
  return Math.sign(x) * Math.pow(Math.abs(x), 1 / 3);
}

/** Linear sRGB → OKLab (Björn Ottosson). */
export function linearSrgbToOklab(rgb: RgbTuple): OklabTuple {
  const r = rgb[0];
  const g = rgb[1];
  const b = rgb[2];
  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;
  const l_ = cbrt(l);
  const m_ = cbrt(m);
  const s_ = cbrt(s);
  return [
    0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_,
  ];
}

/** OKLab → linear sRGB. Cubos + matriz (~14 MAD, sin SFU). */
export function oklabToLinearSrgb(lab: OklabTuple): RgbTuple {
  const L = lab[0];
  const a = lab[1];
  const b = lab[2];
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  return [
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

export function srgbToOklab(rgb: RgbTuple): OklabTuple {
  return linearSrgbToOklab(srgbToLinearRgb(rgb));
}

export function oklabToSrgb(lab: OklabTuple): RgbTuple {
  const lin = oklabToLinearSrgb(lab);
  return [
    linearChannelToSrgb(Math.max(0, lin[0])),
    linearChannelToSrgb(Math.max(0, lin[1])),
    linearChannelToSrgb(Math.max(0, lin[2])),
  ];
}

export function oklabToOklch(lab: OklabTuple): OklchTuple {
  const C = Math.hypot(lab[1], lab[2]);
  let h = (Math.atan2(lab[2], lab[1]) * 180) / Math.PI;
  if (h < 0) h += 360;
  return [lab[0], C, h];
}

export function oklchToOklab(lch: OklchTuple): OklabTuple {
  const hRad = (lch[2] * Math.PI) / 180;
  return [lch[0], lch[1] * Math.cos(hRad), lch[1] * Math.sin(hRad)];
}

/** Diferencia de matiz en (−180, 180], arco más corto. */
export function shortestHueDeltaDeg(h0: number, h1: number): number {
  let d = h1 - h0;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return d;
}

/**
 * Interpolación OKLCH de arco corto. En transiciones inter-cluster refuerza
 * croma en el ecuador (`sin(π t)`) para evitar el valle gris de la mezcla sRGB.
 */
export function mixOklchShortestArc(a: OklchTuple, b: OklchTuple, t: number, chromaBoost = 0.22): OklchTuple {
  const u = Math.max(0, Math.min(1, t));
  const L = a[0] + (b[0] - a[0]) * u;
  const dHue = shortestHueDeltaDeg(a[2], b[2]);
  const h = a[2] + dHue * u;
  const hueSpan = Math.min(1, Math.abs(dHue) / 180);
  const equator = Math.sin(Math.PI * u);
  const C = (a[1] + (b[1] - a[1]) * u) * (1 + chromaBoost * hueSpan * equator);
  return [L, C, ((h % 360) + 360) % 360];
}

export function mixSrgbViaOklch(a: RgbTuple, b: RgbTuple, t: number): RgbTuple {
  const lch0 = oklabToOklch(srgbToOklab(a));
  const lch1 = oklabToOklch(srgbToOklab(b));
  const mixed = mixOklchShortestArc(lch0, lch1, t);
  const lin = oklabToLinearSrgb(oklchToOklab(mixed));
  return [
    Math.max(0, lin[0]),
    Math.max(0, lin[1]),
    Math.max(0, lin[2]),
  ];
}

export function fillClusterOklabFromLinear(linearRgb: Float32Array, outOklab: Float32Array): void {
  const slots = Math.min(16, Math.floor(linearRgb.length / 3), Math.floor(outOklab.length / 3));
  for (let i = 0; i < slots; i++) {
    const lab = linearSrgbToOklab([linearRgb[i * 3]!, linearRgb[i * 3 + 1]!, linearRgb[i * 3 + 2]!]);
    outOklab[i * 3] = lab[0];
    outOklab[i * 3 + 1] = lab[1];
    outOklab[i * 3 + 2] = lab[2];
  }
}

export type ToneMapperId = 'peak' | 'agx';

export const DEFAULT_HDR_EXPOSURE = 1.08;
/** Ganancia 3C histórica. El default 1.08 se calibra contra este valor. */
export const LEGACY_HDR_GAIN = 1.38;

/**
 * Convierte `hdrExposure` (default 1.08) en la ganancia del pase de tonemap.
 * Tras linealizar el FBO y codificar sRGB al final, 1.08 → ~1.32 conserva
 * el punch holográfico 3C sin quemar hubs a blanco plano.
 */
export function resolveHdrGain(hdrExposure: number | undefined, toneMapper: ToneMapperId = 'peak'): number {
  const exp = typeof hdrExposure === 'number' && Number.isFinite(hdrExposure) ? Math.max(0.05, hdrExposure) : DEFAULT_HDR_EXPOSURE;
  if (toneMapper === 'agx') return exp;
  return exp * (1.32 / DEFAULT_HDR_EXPOSURE);
}

export function resolveToneMapper(raw: unknown): ToneMapperId {
  return raw === 'agx' ? 'agx' : 'peak';
}

export function toneMapperUniform(id: ToneMapperId): number {
  return id === 'agx' ? 1 : 0;
}

function saturate(x: number): number {
  return Math.max(0, Math.min(1, x));
}

function agxContrast(x: number): number {
  const x2 = x * x;
  const x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}

/** Aproximación AgX (inset + log2 + contraste) con look Punchy. Entrada/salida lineal. */
export function agxPunchyToneMap(rgb: RgbTuple, exposure = 1): RgbTuple {
  const exp = Math.max(0, exposure);
  let r = Math.max(0, rgb[0]) * exp;
  let g = Math.max(0, rgb[1]) * exp;
  let b = Math.max(0, rgb[2]) * exp;

  const ir = 0.842479062253094 * r + 0.0784335999999992 * g + 0.0792237451477643 * b;
  const ig = 0.0423282422610123 * r + 0.878468636469772 * g + 0.0791661274605434 * b;
  const ib = 0.0423756549057051 * r + 0.0784336 * g + 0.879142973793104 * b;

  const minEv = -12.47393;
  const maxEv = 4.026069;
  const lr = (Math.log2(Math.max(ir, 1e-10)) - minEv) / (maxEv - minEv);
  const lg = (Math.log2(Math.max(ig, 1e-10)) - minEv) / (maxEv - minEv);
  const lb = (Math.log2(Math.max(ib, 1e-10)) - minEv) / (maxEv - minEv);

  r = agxContrast(saturate(lr));
  g = agxContrast(saturate(lg));
  b = agxContrast(saturate(lb));

  const or = 1.19687900512017 * r - 0.0980208811401368 * g - 0.0990297440797205 * b;
  const og = -0.0528968517574562 * r + 1.15190312990417 * g - 0.0989611768448433 * b;
  const ob = -0.0529716355144438 * r - 0.0980434501171241 * g + 1.15107367264116 * b;

  const luma = 0.2126 * or + 0.7152 * og + 0.0722 * ob;
  const punch = 1.28;
  return [
    Math.max(0, luma + (or - luma) * punch),
    Math.max(0, luma + (og - luma) * punch),
    Math.max(0, luma + (ob - luma) * punch),
  ];
}

/** IGN de Jorge Jiménez, un sample en [0, 1). */
export function interleavedGradientNoise(x: number, y: number): number {
  return fract(52.9829189 * fract(0.06711056 * x + 0.00583715 * y));
}

function fract(x: number): number {
  return x - Math.floor(x);
}

/** Dither TPDF ±0.5/255 a partir de dos IGN independientes. */
export function tpdfIgnDither(x: number, y: number): number {
  const u1 = interleavedGradientNoise(x, y);
  const u2 = interleavedGradientNoise(x + 19.19, y + 47.47);
  return (u1 + u2 - 1) * (0.5 / 255);
}

export function resolveFramebufferClearColor(
  backgroundHex: string,
  linearHdr: boolean,
): RgbTuple {
  const srgb = hexToSrgbRgb(backgroundHex);
  return linearHdr ? srgbToLinearRgb(srgb) : srgb;
}
