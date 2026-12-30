import { DEFAULT_SIM_SEED, createDeterministicRng } from '../simulation/leiden';
import type { GraphDataset, GraphSimulationBuffers } from '../types';

export const AMBIENT_DUST_COUNT = 2500;
export const AMBIENT_DUST_MAX = 3000;
export const AMBIENT_NEBULA_MAX = 15;
export const DEFAULT_AMBIENT_VOID = 0.38;

export const AMBIENT_DUST_VERTEX_SHADER = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in float aPhase;
uniform mat4 uViewProj;
uniform vec3 uCamTarget;
uniform float uCamDist;
uniform float uLayoutRadius;
uniform float uTime;
uniform float uPixelScale;
uniform float uOpacity;
out float vAlpha;
void main() {
  float drift = 0.55 + 0.45 * sin(uTime * 0.11 + aPhase * 6.2831853);
  float boxSize = max(uLayoutRadius * 3.2, uCamDist * 2.4);
  float halfBox = boxSize * 0.5;
  float cpuBox = max(1.0, uLayoutRadius * 3.2);
  vec3 p = aPos * (boxSize / cpuBox);
  p.x += sin(uTime * 0.07 + aPhase * 4.1) * 1.8;
  p.y += cos(uTime * 0.05 + aPhase * 3.3) * 1.4;
  p.z += sin(uTime * 0.06 + aPhase * 5.2) * 1.6;
  p = mod(p - uCamTarget + vec3(halfBox), vec3(boxSize)) - vec3(halfBox) + uCamTarget;
  gl_Position = uViewProj * vec4(p, 1.0);
  gl_PointSize = mix(1.45, 3.10, aPhase) * uPixelScale;
  vAlpha = uOpacity * (0.20 + 0.24 * drift);
}
`;

export const AMBIENT_DUST_FRAGMENT_SHADER = `#version 300 es
precision highp float;
in float vAlpha;
out vec4 fragColor;
void main() {
  vec2 uv = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(uv, uv);
  if (r2 > 1.0) discard;
  float mask = exp(-r2 * 3.4);
  fragColor = vec4(vec3(0.68, 0.78, 0.95), vAlpha * mask);
}
`;

export const AMBIENT_NEBULA_VERTEX_SHADER = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec3 aCenter;
layout(location = 2) in vec3 aColor;
layout(location = 3) in float aRadius;
uniform mat4 uViewProj;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform float uOpacity;
uniform float uCamDist;
uniform float uLayoutRadius;
out vec2 vUv;
out vec3 vColor;
out float vAlpha;
void main() {
  float fade = smoothstep(uLayoutRadius * 0.28, uLayoutRadius * 1.05, uCamDist);
  float worldR = max(8.0, aRadius);
  vec3 world = aCenter + (uCamRight * aCorner.x + uCamUp * aCorner.y) * worldR;
  gl_Position = uViewProj * vec4(world, 1.0);
  vUv = aCorner;
  vColor = aColor;
  vAlpha = uOpacity * fade;
}
`;

export const AMBIENT_NEBULA_FRAGMENT_SHADER = `#version 300 es
precision highp float;
in vec2 vUv;
in vec3 vColor;
in float vAlpha;
out vec4 fragColor;
void main() {
  float r2 = dot(vUv, vUv);
  if (r2 > 1.0) discard;
  float mask = exp(-r2 * 2.15) * (1.0 - smoothstep(0.72, 1.0, r2));
  fragColor = vec4(vColor, vAlpha * mask);
}
`;

export interface AmbientDustBuffers {
  count: number;
  positions: Float32Array;
  phases: Float32Array;
}

export interface AmbientNebula {
  x: number;
  y: number;
  z: number;
  r: number;
  g: number;
  b: number;
  radius: number;
  intensity: number;
}

/** Polvo determinista en un cubo uniforme que el shader envuelve alrededor de la cámara. */
export function buildAmbientDust(
  count = AMBIENT_DUST_COUNT,
  layoutRadius = 260,
  seed = DEFAULT_SIM_SEED,
): AmbientDustBuffers {
  const n = Math.max(0, Math.min(AMBIENT_DUST_MAX, count | 0));
  const rng = createDeterministicRng(seed ^ 0x51ed);
  const positions = new Float32Array(n * 3);
  const phases = new Float32Array(n);
  const half = Math.max(40, layoutRadius) * 1.6;
  for (let i = 0; i < n; i++) {
    positions[i * 3] = (rng() * 2 - 1) * half;
    positions[i * 3 + 1] = (rng() * 2 - 1) * half;
    positions[i * 3 + 2] = (rng() * 2 - 1) * half;
    phases[i] = rng();
  }
  return { count: n, positions, phases };
}

/** Hasta 15 nebulosas ancladas a centroides L0, teñidas con el color lineal del clúster. */
export function buildAmbientNebulae(dataset: GraphDataset, out: AmbientNebula[], layoutRadius = 260): number {
  const b = dataset.buffers;
  const N = b.nodeCount;
  const pos = dataset.visualPositions && dataset.visualPositions.length === b.nodePositions.length
    ? dataset.visualPositions
    : b.nodePositions;

  let maxL0 = 0;
  for (let i = 0; i < N; i++) {
    const c = b.nodeClusterL0[i] ?? b.nodeClusterIds[i] ?? 0;
    if (c > maxL0) maxL0 = c;
  }
  const groups = Math.min(AMBIENT_NEBULA_MAX, maxL0 + 1);
  const accX = new Float64Array(groups);
  const accY = new Float64Array(groups);
  const accZ = new Float64Array(groups);
  const accN = new Uint32Array(groups);
  const colR = new Float32Array(groups);
  const colG = new Float32Array(groups);
  const colB = new Float32Array(groups);

  for (let i = 0; i < N; i++) {
    const l0 = Math.min(groups - 1, b.nodeClusterL0[i] ?? 0);
    accX[l0] = (accX[l0] ?? 0) + (pos[i * 3] ?? 0);
    accY[l0] = (accY[l0] ?? 0) + (pos[i * 3 + 1] ?? 0);
    accZ[l0] = (accZ[l0] ?? 0) + (pos[i * 3 + 2] ?? 0);
    accN[l0] = (accN[l0] ?? 0) + 1;
  }

  for (let k = 0; k < Math.min(b.clusterCount, 16); k++) {
    const rgb = clusterLinearRgb(b, k);
    const l0 = k < groups ? k : k % groups;
    colR[l0] = rgb[0];
    colG[l0] = rgb[1];
    colB[l0] = rgb[2];
  }

  const radiusCap = Math.max(28, Math.max(40, layoutRadius) * 0.42);
  let memberSum = 0;
  let memberGroups = 0;
  for (let k = 0; k < groups; k++) {
    if ((accN[k] ?? 0) > 0) {
      memberSum += accN[k]!;
      memberGroups++;
    }
  }
  const meanMembers = memberGroups > 0 ? memberSum / memberGroups : 1;

  let n = 0;
  for (let k = 0; k < groups && n < AMBIENT_NEBULA_MAX; k++) {
    const m = accN[k]!;
    if (m <= 0) continue;
    const clusterRadius = b.clusterRadii[k] ?? 28;
    const radius = Math.min(radiusCap, Math.max(28, clusterRadius * 2.3));
    const sizeT = radius / radiusCap;
    const densT = Math.sqrt(m / Math.max(1, meanMembers));
    const intensity = Math.max(0.38, Math.min(1, 1.08 / (0.62 + 0.38 * sizeT + 0.22 * densT)));
    out[n] = {
      x: accX[k]! / m,
      y: accY[k]! / m,
      z: accZ[k]! / m,
      r: colR[k]! || 0.35,
      g: colG[k]! || 0.42,
      b: colB[k]! || 0.62,
      radius,
      intensity,
    };
    n++;
  }
  return n;
}

function clusterLinearRgb(b: GraphSimulationBuffers, k: number): [number, number, number] {
  const i = k * 3;
  if (b.clusterColorsRgb.length >= i + 3) {
    return [b.clusterColorsRgb[i]!, b.clusterColorsRgb[i + 1]!, b.clusterColorsRgb[i + 2]!];
  }
  return [0.35, 0.42, 0.62];
}

export function packNebulaInstances(
  nebulae: AmbientNebula[],
  count: number,
  outCenter: Float32Array,
  outColor: Float32Array,
  outRadius: Float32Array,
): void {
  for (let i = 0; i < count; i++) {
    const n = nebulae[i]!;
    outCenter[i * 3] = n.x;
    outCenter[i * 3 + 1] = n.y;
    outCenter[i * 3 + 2] = n.z;
    const gain = Number.isFinite(n.intensity) ? Math.max(0.38, Math.min(1, n.intensity)) : 1;
    outColor[i * 3] = n.r * gain;
    outColor[i * 3 + 1] = n.g * gain;
    outColor[i * 3 + 2] = n.b * gain;
    outRadius[i] = n.radius;
  }
}
