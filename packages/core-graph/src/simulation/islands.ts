import { NodeFlag } from '../types';

/**
 * Atracción radial suave de componentes débilmente conectados hacia el conectoma principal.
 * Evita islas satélite que se escapan al vacío, dejándolas como esferas adyacentes.
 */
export function applyPeripheralComponentPull(
  nodeCount: number,
  positions: Float32Array,
  masses: Float32Array,
  nodeFlags: Uint8Array,
  clusterL1: Uint32Array,
  edgeSources: Uint32Array,
  edgeTargets: Uint32Array,
  edgeWeights: Float32Array,
  forces: Float32Array,
  vaultCenter: readonly [number, number, number],
): void {
  if (nodeCount <= 1) return;

  const parent = new Int32Array(nodeCount);
  for (let i = 0; i < nodeCount; i++) parent[i] = i;

  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r]!;
    let c = x;
    while (parent[c] !== r) {
      const n = parent[c]!;
      parent[c] = r;
      c = n;
    }
    return r;
  };

  for (let e = 0; e < edgeSources.length; e++) {
    if ((edgeWeights[e] ?? 0) < 0.08) continue;
    const u = edgeSources[e]!;
    const v = edgeTargets[e]!;
    if (u >= nodeCount || v >= nodeCount) continue;
    if (((nodeFlags[u] ?? 0) & NodeFlag.FUTURE) !== 0) continue;
    if (((nodeFlags[v] ?? 0) & NodeFlag.FUTURE) !== 0) continue;
    const ru = find(u);
    const rv = find(v);
    if (ru !== rv) parent[rv] = ru;
  }

  const counts = new Int32Array(nodeCount);
  const cx = new Float32Array(nodeCount);
  const cy = new Float32Array(nodeCount);
  const cz = new Float32Array(nodeCount);
  for (let i = 0; i < nodeCount; i++) {
    if (((nodeFlags[i] ?? 0) & NodeFlag.FUTURE) !== 0) continue;
    const r = find(i);
    counts[r] = counts[r]! + 1;
    cx[r] = cx[r]! + positions[i * 3]!;
    cy[r] = cy[r]! + positions[i * 3 + 1]!;
    cz[r] = cz[r]! + positions[i * 3 + 2]!;
  }

  let main = -1;
  let mainCount = 0;
  for (let i = 0; i < nodeCount; i++) {
    if (counts[i]! > mainCount) {
      mainCount = counts[i]!;
      main = i;
    }
  }
  if (main < 0 || mainCount < 4) return;

  const invMain = 1 / mainCount;
  const mx = cx[main]! * invMain;
  const my = cy[main]! * invMain;
  const mz = cz[main]! * invMain;

  let mainRadius = 24;
  for (let i = 0; i < nodeCount; i++) {
    if (find(i) !== main) continue;
    if (((nodeFlags[i] ?? 0) & NodeFlag.FUTURE) !== 0) continue;
    const d = Math.hypot(
      positions[i * 3]! - mx,
      positions[i * 3 + 1]! - my,
      positions[i * 3 + 2]! - mz,
    );
    if (d > mainRadius) mainRadius = d;
  }

  const [vx, vy, vz] = vaultCenter;

  for (let i = 0; i < nodeCount; i++) {
    if (((nodeFlags[i] ?? 0) & NodeFlag.FUTURE) !== 0) continue;
    const root = find(i);
    const i3 = i * 3;
    const px = positions[i3]!;
    const py = positions[i3 + 1]!;
    const pz = positions[i3 + 2]!;
    const mi = masses[i] ?? 1;

    const dxm = px - mx;
    const dym = py - my;
    const dzm = pz - mz;
    const distMain = Math.hypot(dxm, dym, dzm);

    if (root !== main && counts[root]! > 0) {
      const inv = 1 / counts[root]!;
      const sx = cx[root]! * inv;
      const sy = cy[root]! * inv;
      const sz = cz[root]! * inv;
      const islandDist = Math.hypot(sx - mx, sy - my, sz - mz);
      const target = mainRadius + 18 + Math.min(22, counts[root]! * 0.35);
      if (islandDist > target) {
        const pull = 0.16 * mi * Math.min(3.6, (islandDist - target) / 18);
        const invD = 1 / Math.max(1e-3, islandDist);
        forces[i3] = forces[i3]! - (sx - mx) * invD * pull;
        forces[i3 + 1] = forces[i3 + 1]! - (sy - my) * invD * pull;
        forces[i3 + 2] = forces[i3 + 2]! - (sz - mz) * invD * pull;
      }
    } else if (distMain > mainRadius * 1.02) {
      const pull = 0.11 * mi * Math.min(3.2, (distMain - mainRadius) / 22);
      const invD = 1 / Math.max(1e-3, distMain);
      forces[i3] = forces[i3]! - dxm * invD * pull;
      forces[i3 + 1] = forces[i3 + 1]! - dym * invD * pull;
      forces[i3 + 2] = forces[i3 + 2]! - dzm * invD * pull;
    }

    const pr = Math.hypot(px - vx, py - vy, pz - vz);
    if (pr > mainRadius * 1.22) {
      const kPeriph = 0.036 * mi;
      forces[i3] = forces[i3]! - (px - vx) * kPeriph;
      forces[i3 + 1] = forces[i3 + 1]! - (py - vy) * kPeriph;
      forces[i3 + 2] = forces[i3 + 2]! - (pz - vz) * kPeriph;
    }

    void clusterL1;
  }
}
