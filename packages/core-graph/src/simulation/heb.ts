import { EdgeKindFlag, NodeFlag, type Vec3Tuple } from '../types';

export interface CentroidUpdateResult {
  vaultCenter: Vec3Tuple;
}

/**
 * Actualiza los centroides de comunidades Macro (`L1`, 16 slots donde 15 = `[[?]]`)
 * y Meso (`L0`), y devuelve el centro global del grafo real (`vaultCenter`).
 */
export function updateClusterCentroids(
  nodeCount: number,
  positions: Float32Array,
  nodeFlags: Uint8Array,
  clusterL1: Uint32Array,
  clusterL0: Uint32Array,
  countL1: number,
  countL0: number,
  outCentroidsL1: Float32Array,
  outCentroidsL0: Float32Array,
): CentroidUpdateResult {
  outCentroidsL1.fill(0);
  outCentroidsL0.fill(0);

  const cnt1 = new Uint32Array(Math.max(16, countL1));
  const cnt0 = new Uint32Array(Math.max(1, countL0));

  let vx = 0;
  let vy = 0;
  let vz = 0;
  let realCount = 0;

  let fx = 0;
  let fy = 0;
  let fz = 0;
  let futCount = 0;

  for (let i = 0; i < nodeCount; i++) {
    const px = positions[i * 3]!;
    const py = positions[i * 3 + 1]!;
    const pz = positions[i * 3 + 2]!;
    const isFut = ((nodeFlags[i] ?? 0) & NodeFlag.FUTURE) !== 0;

    if (isFut) {
      fx += px;
      fy += py;
      fz += pz;
      futCount++;
      continue;
    }

    vx += px;
    vy += py;
    vz += pz;
    realCount++;

    const c1 = clusterL1[i]!;
    if (c1 * 3 + 2 < outCentroidsL1.length) {
      outCentroidsL1[c1 * 3] = outCentroidsL1[c1 * 3]! + px;
      outCentroidsL1[c1 * 3 + 1] = outCentroidsL1[c1 * 3 + 1]! + py;
      outCentroidsL1[c1 * 3 + 2] = outCentroidsL1[c1 * 3 + 2]! + pz;
      cnt1[c1] = cnt1[c1]! + 1;
    }

    if (i < clusterL0.length) {
      const c0 = clusterL0[i]!;
      if (c0 * 3 + 2 < outCentroidsL0.length) {
        outCentroidsL0[c0 * 3] = outCentroidsL0[c0 * 3]! + px;
        outCentroidsL0[c0 * 3 + 1] = outCentroidsL0[c0 * 3 + 1]! + py;
        outCentroidsL0[c0 * 3 + 2] = outCentroidsL0[c0 * 3 + 2]! + pz;
        cnt0[c0] = cnt0[c0]! + 1;
      }
    }
  }

  const invReal = 1.0 / Math.max(1, realCount);
  const vaultCenter: Vec3Tuple = [vx * invReal, vy * invReal, vz * invReal];

  for (let c = 0; c < countL1 && c * 3 + 2 < outCentroidsL1.length; c++) {
    const count = cnt1[c]!;
    if (count > 0) {
      const inv = 1.0 / count;
      outCentroidsL1[c * 3] = outCentroidsL1[c * 3]! * inv;
      outCentroidsL1[c * 3 + 1] = outCentroidsL1[c * 3 + 1]! * inv;
      outCentroidsL1[c * 3 + 2] = outCentroidsL1[c * 3 + 2]! * inv;
    }
  }

  for (let c = 0; c < countL0 && c * 3 + 2 < outCentroidsL0.length; c++) {
    const count = cnt0[c]!;
    if (count > 0) {
      const inv = 1.0 / count;
      outCentroidsL0[c * 3] = outCentroidsL0[c * 3]! * inv;
      outCentroidsL0[c * 3 + 1] = outCentroidsL0[c * 3 + 1]! * inv;
      outCentroidsL0[c * 3 + 2] = outCentroidsL0[c * 3 + 2]! * inv;
    }
  }

  if (futCount > 0 && 15 * 3 + 2 < outCentroidsL1.length) {
    const invF = 1.0 / futCount;
    outCentroidsL1[15 * 3] = fx * invF;
    outCentroidsL1[15 * 3 + 1] = fy * invF;
    outCentroidsL1[15 * 3 + 2] = fz * invF;
  }

  return { vaultCenter };
}

/**
 * Calcula los puntos de control de fibras Bézier (Hierarchical Edge Bundling) en O(E)
 * a partir de los centroides Leiden L0/L1, preservando el espacio negativo central.
 */
export function computeHierarchicalEdgeBundling(
  edgeCount: number,
  edgeSources: Uint32Array,
  edgeTargets: Uint32Array,
  edgeWeights: Float32Array,
  edgeKindFlags: Uint8Array,
  positions: Float32Array,
  clusterL1: Uint32Array,
  clusterL0: Uint32Array,
  centroidsL1: Float32Array,
  centroidsL0: Float32Array,
  vaultCenter: Vec3Tuple,
  outControlPoints: Float32Array,
  options?: HierarchicalBundlingOptions,
): void {
  const [vcX, vcY, vcZ] = vaultCenter;

  for (let e = 0; e < edgeCount; e++) {
    const u = edgeSources[e]!;
    const v = edgeTargets[e]!;
    const w = edgeWeights[e]!;
    const e3 = e * 3;

    const ax = positions[u * 3]!;
    const ay = positions[u * 3 + 1]!;
    const az = positions[u * 3 + 2]!;
    const bx = positions[v * 3]!;
    const by = positions[v * 3 + 1]!;
    const bz = positions[v * 3 + 2]!;

    const mx = (ax + bx) * 0.5;
    const my = (ay + by) * 0.5;
    const mz = (az + bz) * 0.5;

    if (((edgeKindFlags[e] ?? 0) & EdgeKindFlag.FUTURE_LINK) !== 0) {
      outControlPoints[e3] = mx;
      outControlPoints[e3 + 1] = my + 16.0;
      outControlPoints[e3 + 2] = mz;
      continue;
    }

    const c1u = clusterL1[u]!;
    const c1v = clusterL1[v]!;
    const c0u = u < clusterL0.length ? clusterL0[u]! : 0;
    const c0v = v < clusterL0.length ? clusterL0[v]! : 0;

    if (c0u === c0v && c0u * 3 + 2 < centroidsL0.length) {
      // Intrazona fuerte: corta y tensa
      const beta = 0.15 * (1.0 - w);
      const invB = 1.0 - beta;
      outControlPoints[e3] = mx * invB + centroidsL0[c0u * 3]! * beta;
      outControlPoints[e3 + 1] = my * invB + centroidsL0[c0u * 3 + 1]! * beta;
      outControlPoints[e3 + 2] = mz * invB + centroidsL0[c0u * 3 + 2]! * beta;
    } else if (
      c1u === c1v &&
      c0u * 3 + 2 < centroidsL0.length &&
      c0v * 3 + 2 < centroidsL0.length
    ) {
      // Inter-subzona dentro del mismo macro-campo
      const beta = 0.45;
      const invB = 1.0 - beta;
      const cx = (centroidsL0[c0u * 3]! + centroidsL0[c0v * 3]!) * 0.5;
      const cy = (centroidsL0[c0u * 3 + 1]! + centroidsL0[c0v * 3 + 1]!) * 0.5;
      const cz = (centroidsL0[c0u * 3 + 2]! + centroidsL0[c0v * 3 + 2]!) * 0.5;
      outControlPoints[e3] = mx * invB + cx * beta;
      outControlPoints[e3 + 1] = my * invB + cy * beta;
      outControlPoints[e3 + 2] = mz * invB + cz * beta;
    } else if (
      c1u * 3 + 2 < centroidsL1.length &&
      c1v * 3 + 2 < centroidsL1.length
    ) {
      // Tracto inter-campo: agrupado hacia centroides L1 + arqueo radial exterior
      const beta = 0.62;
      const invB = 1.0 - beta;
      const cx = (centroidsL1[c1u * 3]! + centroidsL1[c1v * 3]!) * 0.5;
      const cy = (centroidsL1[c1u * 3 + 1]! + centroidsL1[c1v * 3 + 1]!) * 0.5;
      const cz = (centroidsL1[c1u * 3 + 2]! + centroidsL1[c1v * 3 + 2]!) * 0.5;
      const rx = mx - vcX;
      const ry = my - vcY;
      const rz = mz - vcZ;
      const rLen = Math.hypot(rx, ry, rz) + 1e-4;
      const hVoid = 18.0 * (1.0 - w * 0.5);
      outControlPoints[e3] = mx * invB + cx * beta + (rx / rLen) * hVoid;
      outControlPoints[e3 + 1] = my * invB + cy * beta + (ry / rLen) * hVoid;
      outControlPoints[e3 + 2] = mz * invB + cz * beta + (rz / rLen) * hVoid;
    } else {
      outControlPoints[e3] = mx;
      outControlPoints[e3 + 1] = my;
      outControlPoints[e3 + 2] = mz;
    }
  }

  const out2 = options?.outControlPoints2;
  if (!out2 || out2.length < edgeCount * 3) return;

  const bundling = Math.max(0, Math.min(1.6, options?.edgeBundling ?? 0));
  if (bundling <= 1e-8) {
    // Cúbica degenerada = curva cuadrática actual (C1 = C2 = control cuadrático).
    out2.set(outControlPoints.subarray(0, edgeCount * 3));
    return;
  }

  computeCubicControlPoints(
    edgeCount,
    edgeSources,
    edgeTargets,
    edgeWeights,
    edgeKindFlags,
    positions,
    clusterL1,
    clusterL0,
    centroidsL1,
    centroidsL0,
    outControlPoints,
    out2,
    bundling,
  );
}

export interface HierarchicalBundlingOptions {
  edgeBundling?: number;
  outControlPoints2?: Float32Array;
}

const POLY_MAX = 8;
const polyX = new Float32Array(POLY_MAX);
const polyY = new Float32Array(POLY_MAX);
const polyZ = new Float32Array(POLY_MAX);
const smX = new Float32Array(POLY_MAX);
const smY = new Float32Array(POLY_MAX);
const smZ = new Float32Array(POLY_MAX);
const sampT = new Float32Array(POLY_MAX);

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function mix1(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Normal determinista al segmento de centroides: producto cruz con el eje de
 * menor componente; el signo queda fijado por el par ordenado `(min, max)`.
 */
export function deterministicCentroidNormal(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  clusterA: number,
  clusterB: number,
  out: Float32Array,
): void {
  const minC = clusterA < clusterB ? clusterA : clusterB;
  const maxC = clusterA < clusterB ? clusterB : clusterA;
  const fromMin = clusterA === minC;
  const dx = fromMin ? bx - ax : ax - bx;
  const dy = fromMin ? by - ay : ay - by;
  const dz = fromMin ? bz - az : az - bz;

  const adx = Math.abs(dx);
  const ady = Math.abs(dy);
  const adz = Math.abs(dz);
  let axis = 0;
  if (ady < adx - 1e-12 || (Math.abs(ady - adx) <= 1e-12 && ady < adz)) axis = 1;
  if (adz < (axis === 0 ? adx : ady) - 1e-12) axis = 2;
  if (Math.abs(adx - ady) <= 1e-12 && Math.abs(ady - adz) <= 1e-12) {
    axis = (minC + maxC) % 3;
  }

  let nx = 0;
  let ny = 0;
  let nz = 0;
  if (axis === 0) {
    ny = dz;
    nz = -dy;
  } else if (axis === 1) {
    nx = -dz;
    nz = dx;
  } else {
    nx = dy;
    ny = -dx;
  }
  let len = Math.hypot(nx, ny, nz);
  if (len < 1e-8) {
    // Segmento casi alineado: probar el siguiente eje de forma determinista.
    const axis2 = (axis + 1 + ((minC + maxC) & 1)) % 3;
    nx = 0;
    ny = 0;
    nz = 0;
    if (axis2 === 0) {
      ny = dz;
      nz = -dy;
    } else if (axis2 === 1) {
      nx = -dz;
      nz = dx;
    } else {
      nx = dy;
      ny = -dx;
    }
    len = Math.hypot(nx, ny, nz);
  }
  if (len < 1e-8) {
    nx = 0;
    ny = 1;
    nz = 0;
    len = 1;
  }
  const inv = 1 / len;
  out[0] = nx * inv;
  out[1] = ny * inv;
  out[2] = nz * inv;
}

const normalScratch = new Float32Array(3);

const sm2X = new Float32Array(POLY_MAX);
const sm2Y = new Float32Array(POLY_MAX);
const sm2Z = new Float32Array(POLY_MAX);

function holtenSmooth(count: number, extraBlend = 0): void {
  smX[0] = polyX[0]!;
  smY[0] = polyY[0]!;
  smZ[0] = polyZ[0]!;
  smX[count - 1] = polyX[count - 1]!;
  smY[count - 1] = polyY[count - 1]!;
  smZ[count - 1] = polyZ[count - 1]!;
  for (let k = 1; k < count - 1; k++) {
    smX[k] = (polyX[k - 1]! + polyX[k]! + polyX[k + 1]!) / 3;
    smY[k] = (polyY[k - 1]! + polyY[k]! + polyY[k + 1]!) / 3;
    smZ[k] = (polyZ[k - 1]! + polyZ[k]! + polyZ[k + 1]!) / 3;
  }
  if (extraBlend > 1e-6) {
    // Pasada adicional de suavizado Holten para bundling > 1.0 (haces más densos y cohesivos)
    sm2X[0] = smX[0]!;
    sm2Y[0] = smY[0]!;
    sm2Z[0] = smZ[0]!;
    sm2X[count - 1] = smX[count - 1]!;
    sm2Y[count - 1] = smY[count - 1]!;
    sm2Z[count - 1] = smZ[count - 1]!;
    for (let k = 1; k < count - 1; k++) {
      sm2X[k] = (smX[k - 1]! + smX[k]! + smX[k + 1]!) / 3;
      sm2Y[k] = (smY[k - 1]! + smY[k]! + smY[k + 1]!) / 3;
      sm2Z[k] = (smZ[k - 1]! + smZ[k]! + smZ[k + 1]!) / 3;
    }
    for (let k = 1; k < count - 1; k++) {
      smX[k] = mix1(smX[k]!, sm2X[k]!, extraBlend);
      smY[k] = mix1(smY[k]!, sm2Y[k]!, extraBlend);
      smZ[k] = mix1(smZ[k]!, sm2Z[k]!, extraBlend);
    }
  }
}

function fitCubicLeastSquares(
  count: number,
  p0x: number,
  p0y: number,
  p0z: number,
  p3x: number,
  p3y: number,
  p3z: number,
  outC1: Float32Array,
  outC2: Float32Array,
): void {
  let total = 0;
  sampT[0] = 0;
  for (let i = 1; i < count; i++) {
    total += Math.hypot(smX[i]! - smX[i - 1]!, smY[i]! - smY[i - 1]!, smZ[i]! - smZ[i - 1]!);
    sampT[i] = total;
  }
  if (total < 1e-8) {
    outC1[0] = mix1(p0x, p3x, 1 / 3);
    outC1[1] = mix1(p0y, p3y, 1 / 3);
    outC1[2] = mix1(p0z, p3z, 1 / 3);
    outC2[0] = mix1(p0x, p3x, 2 / 3);
    outC2[1] = mix1(p0y, p3y, 2 / 3);
    outC2[2] = mix1(p0z, p3z, 2 / 3);
    return;
  }
  const invTotal = 1 / total;
  for (let i = 1; i < count - 1; i++) sampT[i] = sampT[i]! * invTotal;
  sampT[count - 1] = 1;

  let s11 = 0;
  let s12 = 0;
  let s22 = 0;
  let r1x = 0;
  let r1y = 0;
  let r1z = 0;
  let r2x = 0;
  let r2y = 0;
  let r2z = 0;

  for (let i = 1; i < count - 1; i++) {
    const t = sampT[i]!;
    const it = 1 - t;
    const a1 = 3 * it * it * t;
    const a2 = 3 * it * t * t;
    const b0 = it * it * it;
    const b3 = t * t * t;
    const rx = smX[i]! - b0 * p0x - b3 * p3x;
    const ry = smY[i]! - b0 * p0y - b3 * p3y;
    const rz = smZ[i]! - b0 * p0z - b3 * p3z;
    s11 += a1 * a1;
    s12 += a1 * a2;
    s22 += a2 * a2;
    r1x += a1 * rx;
    r1y += a1 * ry;
    r1z += a1 * rz;
    r2x += a2 * rx;
    r2y += a2 * ry;
    r2z += a2 * rz;
  }

  const det = s11 * s22 - s12 * s12;
  if (Math.abs(det) < 1e-12) {
    outC1[0] = mix1(p0x, p3x, 1 / 3);
    outC1[1] = mix1(p0y, p3y, 1 / 3);
    outC1[2] = mix1(p0z, p3z, 1 / 3);
    outC2[0] = mix1(p0x, p3x, 2 / 3);
    outC2[1] = mix1(p0y, p3y, 2 / 3);
    outC2[2] = mix1(p0z, p3z, 2 / 3);
    return;
  }
  const invDet = 1 / det;
  outC1[0] = (s22 * r1x - s12 * r2x) * invDet;
  outC1[1] = (s22 * r1y - s12 * r2y) * invDet;
  outC1[2] = (s22 * r1z - s12 * r2z) * invDet;
  outC2[0] = (s11 * r2x - s12 * r1x) * invDet;
  outC2[1] = (s11 * r2y - s12 * r1y) * invDet;
  outC2[2] = (s11 * r2z - s12 * r1z) * invDet;
}

const c1Scratch = new Float32Array(3);
const c2Scratch = new Float32Array(3);

function softClampMag(len: number, knee: number, limit: number): number {
  if (len <= knee || limit <= knee + 1e-6) return len;
  const span = limit - knee;
  const excess = len - knee;
  return knee + span * (excess / (excess + span));
}

function softClampAxial(val: number, lo: number, hi: number): number {
  if (val > hi) {
    const span = Math.max(0.05, (hi - lo) * 0.22);
    const ex = val - hi;
    return hi + span * (ex / (ex + span));
  }
  if (val < lo) {
    const span = Math.max(0.05, (hi - lo) * 0.22);
    const ex = lo - val;
    return lo - span * (ex / (ex + span));
  }
  return val;
}

/**
 * Amortiguación C¹ suave del sobreimpulso de puntos de control cúbicos (Runge overshoot)
 * para garantizar arcos exteriores orgánicos sin horquillas ni quiebres de 90° incluso
 * con curvatura 1.40 y bundling 0.90.
 */
export function dampCubicControlPoints(
  p0x: number,
  p0y: number,
  p0z: number,
  p3x: number,
  p3y: number,
  p3z: number,
  c1: Float32Array,
  c2: Float32Array,
  curvature = 1,
): void {
  const vx = p3x - p0x;
  const vy = p3y - p0y;
  const vz = p3z - p0z;
  const chordLen = Math.hypot(vx, vy, vz);
  if (chordLen < 1e-6) return;

  const invLen = 1 / chordLen;
  const ux = vx * invLen;
  const uy = vy * invLen;
  const uz = vz * invLen;
  const curv = Math.max(0, Math.min(2.6, curvature));
  // Límites unificados CPU/shader: no se aflojan al subir curvatura (evita pellizcos a 2.60).
  const knee = chordLen * 0.46;
  const limit = chordLen * 0.78;

  const dampOne = (
    cx: number,
    cy: number,
    cz: number,
    ctrl: Float32Array,
    isSecond: boolean,
  ): void => {
    const dx = (ctrl[0]! - cx) * curv;
    const dy = (ctrl[1]! - cy) * curv;
    const dz = (ctrl[2]! - cz) * curv;
    const ax = dx * ux + dy * uy + dz * uz;
    const px = dx - ux * ax;
    const py = dy - uy * ax;
    const pz = dz - uz * ax;

    const pLen = Math.hypot(px, py, pz);
    const pScale = pLen > 1e-6 ? softClampMag(pLen, knee, limit) / pLen : 1;
    const minAx = isSecond ? -chordLen * 0.42 : -chordLen * 0.22;
    const maxAx = isSecond ? chordLen * 0.22 : chordLen * 0.42;
    const axClamped = softClampAxial(ax, minAx, maxAx);

    ctrl[0] = cx + ux * axClamped + px * pScale;
    ctrl[1] = cy + uy * axClamped + py * pScale;
    ctrl[2] = cz + uz * axClamped + pz * pScale;
  };

  dampOne(p0x + vx / 3, p0y + vy / 3, p0z + vz / 3, c1, false);
  dampOne(p0x + (2 * vx) / 3, p0y + (2 * vy) / 3, p0z + (2 * vz) / 3, c2, true);
}

const arcScratch = new Float32Array(3);

/**
 * Reparametrización ligera por longitud de arco (4 muestras) para Bézier cúbica.
 * Devuelve t' ∈ [0, 1] con velocidad más uniforme en aristas de alta curvatura.
 */
export function reparameterizeCubicArcLength(
  p0x: number, p0y: number, p0z: number,
  c1x: number, c1y: number, c1z: number,
  c2x: number, c2y: number, c2z: number,
  p3x: number, p3y: number, p3z: number,
  t: number,
): number {
  const samples = 4;
  let total = 0;
  const lens = [0, 0, 0, 0];
  let px = p0x;
  let py = p0y;
  let pz = p0z;
  for (let i = 1; i <= samples; i++) {
    evalCubicBezier(p0x, p0y, p0z, c1x, c1y, c1z, c2x, c2y, c2z, p3x, p3y, p3z, i / samples, arcScratch);
    const d = Math.hypot(arcScratch[0]! - px, arcScratch[1]! - py, arcScratch[2]! - pz);
    lens[i - 1] = d;
    total += d;
    px = arcScratch[0]!;
    py = arcScratch[1]!;
    pz = arcScratch[2]!;
  }
  if (total < 1e-8) return t < 0 ? 0 : t > 1 ? 1 : t;
  const target = (t < 0 ? 0 : t > 1 ? 1 : t) * total;
  let acc = 0;
  for (let i = 0; i < samples; i++) {
    const seg = lens[i]!;
    if (acc + seg >= target || i === samples - 1) {
      const local = seg > 1e-8 ? (target - acc) / seg : 0;
      return (i + local) / samples;
    }
    acc += seg;
  }
  return 1;
}

function computeCubicControlPoints(
  edgeCount: number,
  edgeSources: Uint32Array,
  edgeTargets: Uint32Array,
  edgeWeights: Float32Array,
  edgeKindFlags: Uint8Array,
  positions: Float32Array,
  clusterL1: Uint32Array,
  clusterL0: Uint32Array,
  centroidsL1: Float32Array,
  centroidsL0: Float32Array,
  ioControlPoints: Float32Array,
  outControlPoints2: Float32Array,
  edgeBundling: number,
): void {
  for (let e = 0; e < edgeCount; e++) {
    const e3 = e * 3;
    const qx = ioControlPoints[e3]!;
    const qy = ioControlPoints[e3 + 1]!;
    const qz = ioControlPoints[e3 + 2]!;

    if (((edgeKindFlags[e] ?? 0) & EdgeKindFlag.FUTURE_LINK) !== 0) {
      outControlPoints2[e3] = qx;
      outControlPoints2[e3 + 1] = qy;
      outControlPoints2[e3 + 2] = qz;
      continue;
    }

    const u = edgeSources[e]!;
    const v = edgeTargets[e]!;
    const w = edgeWeights[e]!;
    const p0x = positions[u * 3]!;
    const p0y = positions[u * 3 + 1]!;
    const p0z = positions[u * 3 + 2]!;
    const p3x = positions[v * 3]!;
    const p3y = positions[v * 3 + 1]!;
    const p3z = positions[v * 3 + 2]!;

    const c1u = clusterL1[u]!;
    const c1v = clusterL1[v]!;
    const c0u = u < clusterL0.length ? clusterL0[u]! : 0;
    const c0v = v < clusterL0.length ? clusterL0[v]! : 0;

    if (c0u === c0v) {
      // Intra-L0: preservar la cuadrática actual (C1 = C2 = control).
      outControlPoints2[e3] = qx;
      outControlPoints2[e3 + 1] = qy;
      outControlPoints2[e3 + 2] = qz;
      continue;
    }

    let polyCount = 0;
    polyX[0] = p0x;
    polyY[0] = p0y;
    polyZ[0] = p0z;

    if (
      c1u === c1v &&
      c0u * 3 + 2 < centroidsL0.length &&
      c0v * 3 + 2 < centroidsL0.length
    ) {
      polyX[1] = centroidsL0[c0u * 3]!;
      polyY[1] = centroidsL0[c0u * 3 + 1]!;
      polyZ[1] = centroidsL0[c0u * 3 + 2]!;
      polyX[2] = centroidsL0[c0v * 3]!;
      polyY[2] = centroidsL0[c0v * 3 + 1]!;
      polyZ[2] = centroidsL0[c0v * 3 + 2]!;
      polyX[3] = p3x;
      polyY[3] = p3y;
      polyZ[3] = p3z;
      polyCount = 4;
    } else if (c1u * 3 + 2 < centroidsL1.length && c1v * 3 + 2 < centroidsL1.length) {
      const ax = centroidsL1[c1u * 3]!;
      const ay = centroidsL1[c1u * 3 + 1]!;
      const az = centroidsL1[c1u * 3 + 2]!;
      const bx = centroidsL1[c1v * 3]!;
      const by = centroidsL1[c1v * 3 + 1]!;
      const bz = centroidsL1[c1v * 3 + 2]!;
      deterministicCentroidNormal(ax, ay, az, bx, by, bz, c1u, c1v, normalScratch);
      const dist = Math.hypot(bx - ax, by - ay, bz - az);
      const h = 0.18 * dist;
      polyX[1] = ax;
      polyY[1] = ay;
      polyZ[1] = az;
      polyX[2] = (ax + bx) * 0.5 + normalScratch[0]! * h;
      polyY[2] = (ay + by) * 0.5 + normalScratch[1]! * h;
      polyZ[2] = (az + bz) * 0.5 + normalScratch[2]! * h;
      polyX[3] = bx;
      polyY[3] = by;
      polyZ[3] = bz;
      polyX[4] = p3x;
      polyY[4] = p3y;
      polyZ[4] = p3z;
      polyCount = 5;
    } else {
      outControlPoints2[e3] = qx;
      outControlPoints2[e3 + 1] = qy;
      outControlPoints2[e3 + 2] = qz;
      continue;
    }

    const extraT = edgeBundling > 1.0 ? clamp01((edgeBundling - 1.0) / 0.6) : 0;
    holtenSmooth(polyCount, extraT);
    fitCubicLeastSquares(polyCount, p0x, p0y, p0z, p3x, p3y, p3z, c1Scratch, c2Scratch);

    if (extraT > 1e-6) {
      // Cohesión extra en [1.0..1.6]: compacta C1/C2 hacia la columna vertebral compartida del tracto
      const tighten = extraT * 0.44;
      let sp1x: number;
      let sp1y: number;
      let sp1z: number;
      let sp2x: number;
      let sp2y: number;
      let sp2z: number;
      if (polyCount === 5) {
        sp1x = mix1(polyX[1]!, polyX[2]!, 0.55);
        sp1y = mix1(polyY[1]!, polyY[2]!, 0.55);
        sp1z = mix1(polyZ[1]!, polyZ[2]!, 0.55);
        sp2x = mix1(polyX[3]!, polyX[2]!, 0.55);
        sp2y = mix1(polyY[3]!, polyY[2]!, 0.55);
        sp2z = mix1(polyZ[3]!, polyZ[2]!, 0.55);
      } else {
        sp1x = polyX[1]!;
        sp1y = polyY[1]!;
        sp1z = polyZ[1]!;
        sp2x = polyX[2]!;
        sp2y = polyY[2]!;
        sp2z = polyZ[2]!;
      }
      c1Scratch[0] = mix1(c1Scratch[0]!, sp1x, tighten);
      c1Scratch[1] = mix1(c1Scratch[1]!, sp1y, tighten);
      c1Scratch[2] = mix1(c1Scratch[2]!, sp1z, tighten);
      c2Scratch[0] = mix1(c2Scratch[0]!, sp2x, tighten);
      c2Scratch[1] = mix1(c2Scratch[1]!, sp2y, tighten);
      c2Scratch[2] = mix1(c2Scratch[2]!, sp2z, tighten);
    }

    dampCubicControlPoints(p0x, p0y, p0z, p3x, p3y, p3z, c1Scratch, c2Scratch);

    const baseBundling = Math.min(1.0, edgeBundling);
    const baseS = baseBundling * (1 - 0.35 * clamp01(w));
    const s = extraT > 1e-6 ? Math.min(1.0, baseS + (1.0 - baseS) * extraT * 0.65) : baseS;
    const chord1x = p0x + (p3x - p0x) / 3;
    const chord1y = p0y + (p3y - p0y) / 3;
    const chord1z = p0z + (p3z - p0z) / 3;
    const chord2x = p0x + (2 * (p3x - p0x)) / 3;
    const chord2y = p0y + (2 * (p3y - p0y)) / 3;
    const chord2z = p0z + (2 * (p3z - p0z)) / 3;

    ioControlPoints[e3] = mix1(chord1x, c1Scratch[0]!, s);
    ioControlPoints[e3 + 1] = mix1(chord1y, c1Scratch[1]!, s);
    ioControlPoints[e3 + 2] = mix1(chord1z, c1Scratch[2]!, s);
    outControlPoints2[e3] = mix1(chord2x, c2Scratch[0]!, s);
    outControlPoints2[e3 + 1] = mix1(chord2y, c2Scratch[1]!, s);
    outControlPoints2[e3 + 2] = mix1(chord2z, c2Scratch[2]!, s);
  }
}

/** Evalúa una Bézier cúbica (tests / CPU). */
export function evalCubicBezier(
  p0x: number, p0y: number, p0z: number,
  c1x: number, c1y: number, c1z: number,
  c2x: number, c2y: number, c2z: number,
  p3x: number, p3y: number, p3z: number,
  t: number,
  out: Float32Array,
): void {
  const it = 1 - t;
  const it2 = it * it;
  const t2 = t * t;
  out[0] = it2 * it * p0x + 3 * it2 * t * c1x + 3 * it * t2 * c2x + t2 * t * p3x;
  out[1] = it2 * it * p0y + 3 * it2 * t * c1y + 3 * it * t2 * c2y + t2 * t * p3y;
  out[2] = it2 * it * p0z + 3 * it2 * t * c1z + 3 * it * t2 * c2z + t2 * t * p3z;
}

/** Punto medio de la cuadrática actual. */
export function evalQuadraticMid(
  p0x: number, p0y: number, p0z: number,
  cx: number, cy: number, cz: number,
  p3x: number, p3y: number, p3z: number,
  out: Float32Array,
): void {
  out[0] = 0.25 * p0x + 0.5 * cx + 0.25 * p3x;
  out[1] = 0.25 * p0y + 0.5 * cy + 0.25 * p3y;
  out[2] = 0.25 * p0z + 0.5 * cz + 0.25 * p3z;
}
