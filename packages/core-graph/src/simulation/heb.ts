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
}
