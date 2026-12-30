import type { RgbTuple } from '../types';
import { linearChannelToSrgb } from '../visual/color';

/**
 * Coloración perceptual en OKLCH ordenada circularmente por el vector de Fiedler
 * de la matriz de tráfico inter-comunidad `T_ab`.
 */

export function oklchToSrgb(L: number, C: number, hDeg: number): RgbTuple {
  const hRad = (hDeg * Math.PI) / 180;
  const a = C * Math.cos(hRad);
  const b = C * Math.sin(hRad);

  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const rLin = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const gLin = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const bLin = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s;

  return [
    linearChannelToSrgb(Math.max(0, Math.min(1, rLin))),
    linearChannelToSrgb(Math.max(0, Math.min(1, gLin))),
    linearChannelToSrgb(Math.max(0, Math.min(1, bLin))),
  ];
}

/**
 * Construye una paleta de 16 slots RGB (`Float32Array(48)`), donde `[0..K-1]` son
 * los macro-campos Leiden ordenados por Fiedler y el slot `15` queda reservado
 * para el enjambre exterior de Conceptos Futuros `[[?]]`.
 */
export function computeOklchPalette(
  clusterCount: number,
  realCount: number,
  clusterL1: Uint32Array,
  realAdjOffsets: Uint32Array,
  realAdjNeighbors: Uint32Array,
  realAdjWeights: Float32Array,
): Float32Array {
  const K = Math.max(1, Math.min(15, clusterCount));
  const traffic = new Float32Array(K * K);
  const tot = new Float32Array(K);
  const intra = new Float32Array(K);

  for (let u = 0; u < realCount; u++) {
    const cu = clusterL1[u]!;
    if (cu >= K) continue;
    const start = realAdjOffsets[u]!;
    const end = realAdjOffsets[u + 1]!;
    for (let k = start; k < end; k++) {
      const cv = clusterL1[realAdjNeighbors[k]!]!;
      if (cv >= K) continue;
      const w = realAdjWeights[k]!;
      tot[cu] = tot[cu]! + w;
      if (cu === cv) {
        intra[cu] = intra[cu]! + w;
      } else {
        traffic[cu * K + cv] = traffic[cu * K + cv]! + w;
      }
    }
  }

  for (let a = 0; a < K; a++) {
    for (let b = 0; b < K; b++) {
      if (a !== b && tot[a]! > 0 && tot[b]! > 0) {
        traffic[a * K + b] = traffic[a * K + b]! / Math.sqrt(tot[a]! * tot[b]!);
      }
    }
  }

  // Vector de Fiedler aproximado sobre Laplaciano normalizado (30 iteraciones < 0.2 ms)
  const v = new Float32Array(K);
  for (let i = 0; i < K; i++) {
    v[i] = Math.cos(((i + 0.5) * Math.PI) / K);
  }
  const tmp = new Float32Array(K);

  for (let iter = 0; iter < 30; iter++) {
    let mean = 0;
    for (let i = 0; i < K; i++) {
      let sum = 0;
      const row = i * K;
      for (let j = 0; j < K; j++) {
        sum += traffic[row + j]! * v[j]!;
      }
      tmp[i] = v[i]! * 0.65 + sum * 0.35;
      mean += tmp[i]!;
    }
    mean /= K;
    let norm = 0;
    for (let i = 0; i < K; i++) {
      const val = tmp[i]! - mean;
      tmp[i] = val;
      norm += val * val;
    }
    norm = Math.sqrt(norm) || 1;
    for (let i = 0; i < K; i++) {
      v[i] = tmp[i]! / norm;
    }
  }

  const rank = Array.from({ length: K }, (_, i) => i).sort((a, b) => v[a]! - v[b]!);
  const colorsRgb = new Float32Array(16 * 3);

  for (let r = 0; r < K; r++) {
    const cId = rank[r]!;
    const hue = (r / K) * 360.0 + 18.0;
    const cohesion = tot[cId]! > 0 ? Math.min(1, intra[cId]! / tot[cId]!) : 0.5;
    const chroma = 0.14 + 0.05 * cohesion;
    const [sr, sg, sb] = oklchToSrgb(0.68, chroma, hue);
    colorsRgb[cId * 3] = sr;
    colorsRgb[cId * 3 + 1] = sg;
    colorsRgb[cId * 3 + 2] = sb;
  }

  // Slot 15 reservado para Conceptos Futuros [[?]]
  const [fr, fg, fb] = oklchToSrgb(0.76, 0.11, 215);
  colorsRgb[15 * 3] = fr;
  colorsRgb[15 * 3 + 1] = fg;
  colorsRgb[15 * 3 + 2] = fb;

  return colorsRgb;
}
