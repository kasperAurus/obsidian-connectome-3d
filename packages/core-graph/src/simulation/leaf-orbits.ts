import { EdgeKindFlag, NodeFlag, type CsrAdjacency } from '../types';

export interface LeafOrbitInput {
  nodeCount: number;
  positions: Float32Array;
  nodeFlags: Uint8Array;
  clusterL1: Uint32Array;
  centroidsL1: Float32Array;
  csr: CsrAdjacency;
  edgeKindFlags: Uint8Array;
  leafOrbit: number;
  /** Posiciones asentadas previas a la órbita; si faltan se copian desde `positions`. */
  preOrbitPositions?: Float32Array;
}

export interface LeafOrbitResult {
  leafCount: number;
  movedCount: number;
  preOrbitPositions: Float32Array;
}

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function isFutureNode(flags: Uint8Array, i: number): boolean {
  return ((flags[i] ?? 0) & NodeFlag.FUTURE) !== 0;
}

/**
 * Grado real desde CSR, ignorando `FUTURE_LINK` y nodos `FUTURE`.
 */
export function computeRealDegrees(
  nodeCount: number,
  csr: CsrAdjacency,
  nodeFlags: Uint8Array,
  edgeKindFlags: Uint8Array,
  outDegrees: Uint32Array,
): void {
  outDegrees.fill(0);
  const { offsets, neighbors, edgeIndices } = csr;
  for (let i = 0; i < nodeCount; i++) {
    if (isFutureNode(nodeFlags, i)) continue;
    const start = offsets[i] ?? 0;
    const end = offsets[i + 1] ?? start;
    let deg = 0;
    for (let k = start; k < end; k++) {
      const nb = neighbors[k]!;
      if (nb >= nodeCount || isFutureNode(nodeFlags, nb)) continue;
      const e = edgeIndices[k] ?? 0;
      if (((edgeKindFlags[e] ?? 0) & EdgeKindFlag.FUTURE_LINK) !== 0) continue;
      deg++;
    }
    outDegrees[i] = deg;
  }
}

export function isLeafNode(flags: number, degree: number): boolean {
  if ((flags & (NodeFlag.HUB | NodeFlag.PINNED | NodeFlag.FUTURE)) !== 0) return false;
  return degree === 1 || degree === 2;
}

function medianInPlace(values: Float32Array, count: number): number {
  if (count <= 0) return 6;
  // Insertion sort: grupos de hojas por padre son pequeños.
  for (let i = 1; i < count; i++) {
    const key = values[i]!;
    let j = i - 1;
    while (j >= 0 && values[j]! > key) {
      values[j + 1] = values[j]!;
      j--;
    }
    values[j + 1] = key;
  }
  const mid = count >> 1;
  return count % 2 === 1 ? values[mid]! : 0.5 * (values[mid - 1]! + values[mid]!);
}

function shellCapacity(shell: number): number {
  return Math.max(6, Math.floor(4 * Math.PI * (1 + 0.55 * shell) * (1 + 0.55 * shell)));
}

/**
 * Reubica hojas (grado 1–2) en cáscaras de Fibonacci alrededor de su padre.
 * Determinista, O(N + E), pensado para ejecutarse una vez al asentar el layout.
 */
export function applyLeafOrbits(input: LeafOrbitInput): LeafOrbitResult {
  const {
    nodeCount,
    positions,
    nodeFlags,
    clusterL1,
    centroidsL1,
    csr,
    edgeKindFlags,
  } = input;
  const leafOrbit = clamp01(input.leafOrbit);

  let pre = input.preOrbitPositions;
  if (!pre || pre.length !== positions.length) {
    pre = new Float32Array(positions);
  }

  const degrees = new Uint32Array(nodeCount);
  computeRealDegrees(nodeCount, csr, nodeFlags, edgeKindFlags, degrees);

  const parentOf = new Int32Array(nodeCount);
  parentOf.fill(-1);
  const useL1Parent = new Uint8Array(nodeCount);
  let leafCount = 0;

  const { offsets, neighbors, edgeIndices, weights } = csr;

  for (let i = 0; i < nodeCount; i++) {
    const fl = nodeFlags[i] ?? 0;
    if (!isLeafNode(fl, degrees[i]!)) continue;
    leafCount++;

    const start = offsets[i] ?? 0;
    const end = offsets[i + 1] ?? start;
    let best = -1;
    let bestDeg = -1;
    let bestW = -1;
    let realNb = 0;
    let leafNb = 0;
    for (let k = start; k < end; k++) {
      const nb = neighbors[k]!;
      if (nb >= nodeCount || isFutureNode(nodeFlags, nb)) continue;
      const e = edgeIndices[k] ?? 0;
      if (((edgeKindFlags[e] ?? 0) & EdgeKindFlag.FUTURE_LINK) !== 0) continue;
      realNb++;
      if (isLeafNode(nodeFlags[nb] ?? 0, degrees[nb]!)) leafNb++;
      const nd = degrees[nb]!;
      const w = weights[k] ?? 0;
      if (
        nd > bestDeg ||
        (nd === bestDeg && w > bestW) ||
        (nd === bestDeg && w === bestW && (best < 0 || nb < best))
      ) {
        best = nb;
        bestDeg = nd;
        bestW = w;
      }
    }

    if (realNb >= 2 && leafNb === realNb) {
      useL1Parent[i] = 1;
      parentOf[i] = clusterL1[i] ?? 0;
    } else if (best >= 0) {
      parentOf[i] = best;
    }
  }

  // Agrupar hojas por clave de padre: nodo padre, o L1+N si ambos vecinos son hojas.
  const groupCount = nodeCount + 16;
  const groupHead = new Int32Array(groupCount);
  groupHead.fill(-1);
  const nextLeaf = new Int32Array(nodeCount);
  nextLeaf.fill(-1);
  const groupSize = new Uint32Array(groupCount);

  for (let i = 0; i < nodeCount; i++) {
    if (parentOf[i]! < 0 && useL1Parent[i] === 0) continue;
    if (!isLeafNode(nodeFlags[i] ?? 0, degrees[i]!)) continue;
    const key = useL1Parent[i] !== 0 ? nodeCount + (parentOf[i]! & 15) : parentOf[i]!;
    if (key < 0 || key >= groupCount) continue;
    nextLeaf[i] = groupHead[key]!;
    groupHead[key] = i;
    groupSize[key] = groupSize[key]! + 1;
  }

  const distScratch = new Float32Array(Math.max(8, leafCount));
  let movedCount = 0;

  for (let g = 0; g < groupCount; g++) {
    const nLeaves = groupSize[g]!;
    if (nLeaves === 0) continue;

    let px: number;
    let py: number;
    let pz: number;
    let l1x = 0;
    let l1y = 0;
    let l1z = 0;
    if (g >= nodeCount) {
      const c = g - nodeCount;
      px = centroidsL1[c * 3] ?? 0;
      py = centroidsL1[c * 3 + 1] ?? 0;
      pz = centroidsL1[c * 3 + 2] ?? 0;
      l1x = px;
      l1y = py;
      l1z = pz;
    } else {
      px = pre[g * 3]!;
      py = pre[g * 3 + 1]!;
      pz = pre[g * 3 + 2]!;
      const c1 = clusterL1[g] ?? 0;
      l1x = centroidsL1[c1 * 3] ?? 0;
      l1y = centroidsL1[c1 * 3 + 1] ?? 0;
      l1z = centroidsL1[c1 * 3 + 2] ?? 0;
    }

    const dists = nLeaves <= distScratch.length ? distScratch : new Float32Array(nLeaves);
    let maxR = 0;
    let di = 0;
    for (let leaf = groupHead[g]!; leaf >= 0; leaf = nextLeaf[leaf]!) {
      const dx = pre[leaf * 3]! - px;
      const dy = pre[leaf * 3 + 1]! - py;
      const dz = pre[leaf * 3 + 2]! - pz;
      const d = Math.hypot(dx, dy, dz);
      dists[di++] = d;
      if (d > maxR) maxR = d;
    }
    const rP = medianInPlace(dists, nLeaves);
    const rCap = 0.9 * Math.max(maxR, rP, 1e-4);

    let outwardX = px - l1x;
    let outwardY = py - l1y;
    let outwardZ = pz - l1z;
    const oLen = Math.hypot(outwardX, outwardY, outwardZ);
    if (oLen > 1e-6) {
      outwardX /= oLen;
      outwardY /= oLen;
      outwardZ /= oLen;
    } else {
      outwardX = 0;
      outwardY = 1;
      outwardZ = 0;
    }

    // Recorrer hojas en orden de índice para determinismo (la lista enlazada es LIFO).
    const ordered = new Int32Array(nLeaves);
    let oi = 0;
    for (let leaf = groupHead[g]!; leaf >= 0; leaf = nextLeaf[leaf]!) ordered[oi++] = leaf;
    ordered.sort();

    let assigned = 0;
    let shell = 0;
    while (assigned < nLeaves) {
      const cap = shellCapacity(shell);
      const take = Math.min(cap, nLeaves - assigned);
      let radius = rP * (0.72 + 0.34 * shell);
      if (radius > rCap) radius = rCap;
      if (radius < 1e-4) radius = 1e-4;

      for (let s = 0; s < take; s++) {
        const leaf = ordered[assigned + s]!;
        const fl = nodeFlags[leaf] ?? 0;
        if ((fl & NodeFlag.PINNED) !== 0) continue;

        const t = take === 1 ? 0.5 : s / (take - 1);
        const y = 1 - 2 * t;
        const rxy = Math.sqrt(Math.max(0, 1 - y * y));
        const theta = GOLDEN_ANGLE * (assigned + s);
        let dx = Math.cos(theta) * rxy;
        let dy = y;
        let dz = Math.sin(theta) * rxy;
        dx += outwardX * 0.35;
        dy += outwardY * 0.35;
        dz += outwardZ * 0.35;
        const dLen = Math.hypot(dx, dy, dz) || 1;
        dx /= dLen;
        dy /= dLen;
        dz /= dLen;

        const ox = px + dx * radius;
        const oy = py + dy * radius;
        const oz = pz + dz * radius;
        const cx = pre[leaf * 3]!;
        const cy = pre[leaf * 3 + 1]!;
        const cz = pre[leaf * 3 + 2]!;
        positions[leaf * 3] = cx + (ox - cx) * leafOrbit;
        positions[leaf * 3 + 1] = cy + (oy - cy) * leafOrbit;
        positions[leaf * 3 + 2] = cz + (oz - cz) * leafOrbit;
        movedCount++;
      }
      assigned += take;
      shell++;
    }
  }

  // Restaurar no-hojas y pinned desde pre-órbita (reaplicación interactiva limpia).
  for (let i = 0; i < nodeCount; i++) {
    const fl = nodeFlags[i] ?? 0;
    if (!isLeafNode(fl, degrees[i]!) || (fl & NodeFlag.PINNED) !== 0) {
      positions[i * 3] = pre[i * 3]!;
      positions[i * 3 + 1] = pre[i * 3 + 1]!;
      positions[i * 3 + 2] = pre[i * 3 + 2]!;
    }
  }

  return { leafCount, movedCount, preOrbitPositions: pre };
}

/** Dispersión angular media de hojas respecto al rayo centro→padre (tests anti-erizo). */
export function meanLeafAngularSpread(
  nodeCount: number,
  positions: Float32Array,
  nodeFlags: Uint8Array,
  degrees: Uint32Array,
  parentOf: Int32Array,
  vaultCenter: readonly [number, number, number],
): number {
  let sum = 0;
  let n = 0;
  for (let i = 0; i < nodeCount; i++) {
    if (!isLeafNode(nodeFlags[i] ?? 0, degrees[i]!)) continue;
    const p = parentOf[i]!;
    if (p < 0) continue;
    const px = positions[p * 3]!;
    const py = positions[p * 3 + 1]!;
    const pz = positions[p * 3 + 2]!;
    const rx = px - vaultCenter[0];
    const ry = py - vaultCenter[1];
    const rz = pz - vaultCenter[2];
    const rLen = Math.hypot(rx, ry, rz) || 1;
    const lx = positions[i * 3]! - px;
    const ly = positions[i * 3 + 1]! - py;
    const lz = positions[i * 3 + 2]! - pz;
    const lLen = Math.hypot(lx, ly, lz) || 1;
    const dot = (rx * lx + ry * ly + rz * lz) / (rLen * lLen);
    const ang = Math.acos(Math.max(-1, Math.min(1, dot)));
    sum += ang;
    n++;
  }
  return n > 0 ? sum / n : 0;
}
