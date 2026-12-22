import { NodeFlag } from '../types';

/**
 * Octree 3D Barnes-Hut plano sin GC (`FlatOctreePool`).
 * Preasigna buffers planos reutilizables cada tick sin recursión JS.
 */
export class FlatOctreePool {
  public readonly maxOctNodes: number;
  public count = 0;

  public readonly cx: Float32Array;
  public readonly cy: Float32Array;
  public readonly cz: Float32Array;
  public readonly halfSize: Float32Array;

  public readonly mass: Float32Array;
  public readonly comX: Float32Array;
  public readonly comY: Float32Array;
  public readonly comZ: Float32Array;

  public readonly children: Int32Array;
  public readonly bodyIndex: Int32Array;
  private readonly traversalStack: Int32Array;

  constructor(maxOctNodes: number) {
    this.maxOctNodes = Math.max(256, maxOctNodes);
    this.cx = new Float32Array(this.maxOctNodes);
    this.cy = new Float32Array(this.maxOctNodes);
    this.cz = new Float32Array(this.maxOctNodes);
    this.halfSize = new Float32Array(this.maxOctNodes);

    this.mass = new Float32Array(this.maxOctNodes);
    this.comX = new Float32Array(this.maxOctNodes);
    this.comY = new Float32Array(this.maxOctNodes);
    this.comZ = new Float32Array(this.maxOctNodes);

    this.children = new Int32Array(this.maxOctNodes * 8);
    this.bodyIndex = new Int32Array(this.maxOctNodes);
    this.traversalStack = new Int32Array(256);
  }

  private allocNode(cx: number, cy: number, cz: number, hs: number): number {
    const idx = this.count++;
    if (idx >= this.maxOctNodes) return -1;

    this.cx[idx] = cx;
    this.cy[idx] = cy;
    this.cz[idx] = cz;
    this.halfSize[idx] = hs;
    this.mass[idx] = 0;
    this.comX[idx] = 0;
    this.comY[idx] = 0;
    this.comZ[idx] = 0;
    this.bodyIndex[idx] = -1;

    const base = idx * 8;
    for (let k = 0; k < 8; k++) {
      this.children[base + k] = -1;
    }
    return idx;
  }

  public build(
    positions: Float32Array,
    masses: Float32Array,
    nodeFlags: Uint8Array,
    nodeCount: number,
  ): void {
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    let validCount = 0;

    for (let i = 0; i < nodeCount; i++) {
      if (((nodeFlags[i] ?? 0) & NodeFlag.FUTURE) !== 0) continue;
      const x = positions[i * 3]!;
      const y = positions[i * 3 + 1]!;
      const z = positions[i * 3 + 2]!;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
      validCount++;
    }

    this.count = 0;
    if (validCount === 0) {
      this.allocNode(0, 0, 0, 10);
      return;
    }

    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    const hs = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 10) * 0.52;
    this.allocNode(cx, cy, cz, hs);

    const MAX_DEPTH = 16;

    for (let i = 0; i < nodeCount; i++) {
      if (((nodeFlags[i] ?? 0) & NodeFlag.FUTURE) !== 0) continue;
      const px = positions[i * 3]!;
      const py = positions[i * 3 + 1]!;
      const pz = positions[i * 3 + 2]!;
      const mi = masses[i]!;

      let cur = 0;
      let depth = 0;

      while (true) {
        const bIdx = this.bodyIndex[cur]!;
        if (bIdx === -1 && this.mass[cur] === 0) {
          this.bodyIndex[cur] = i;
          this.mass[cur] = mi;
          this.comX[cur] = px;
          this.comY[cur] = py;
          this.comZ[cur] = pz;
          break;
        }

        if (depth >= MAX_DEPTH) {
          const oldM = this.mass[cur]!;
          const nm = oldM + mi;
          this.comX[cur] = (this.comX[cur]! * oldM + px * mi) / nm;
          this.comY[cur] = (this.comY[cur]! * oldM + py * mi) / nm;
          this.comZ[cur] = (this.comZ[cur]! * oldM + pz * mi) / nm;
          this.mass[cur] = nm;
          this.bodyIndex[cur] = -2;
          break;
        }

        if (bIdx >= 0) {
          const oldI = bIdx;
          this.bodyIndex[cur] = -1;
          const ox = positions[oldI * 3]!;
          const oy = positions[oldI * 3 + 1]!;
          const oz = positions[oldI * 3 + 2]!;
          const om = masses[oldI]!;

          const curCx = this.cx[cur]!;
          const curCy = this.cy[cur]!;
          const curCz = this.cz[cur]!;
          const octOld =
            (ox >= curCx ? 1 : 0) |
            (oy >= curCy ? 2 : 0) |
            (oz >= curCz ? 4 : 0);
          const nhs = this.halfSize[cur]! * 0.5;
          const ch = this.allocNode(
            curCx + (octOld & 1 ? nhs : -nhs),
            curCy + (octOld & 2 ? nhs : -nhs),
            curCz + (octOld & 4 ? nhs : -nhs),
            nhs,
          );
          if (ch === -1) break;
          this.children[cur * 8 + octOld] = ch;
          this.bodyIndex[ch] = oldI;
          this.mass[ch] = om;
          this.comX[ch] = ox;
          this.comY[ch] = oy;
          this.comZ[ch] = oz;
        }

        const curCx = this.cx[cur]!;
        const curCy = this.cy[cur]!;
        const curCz = this.cz[cur]!;
        const oct =
          (px >= curCx ? 1 : 0) |
          (py >= curCy ? 2 : 0) |
          (pz >= curCz ? 4 : 0);
        let ch = this.children[cur * 8 + oct]!;
        if (ch === -1) {
          const nhs = this.halfSize[cur]! * 0.5;
          ch = this.allocNode(
            curCx + (oct & 1 ? nhs : -nhs),
            curCy + (oct & 2 ? nhs : -nhs),
            curCz + (oct & 4 ? nhs : -nhs),
            nhs,
          );
          if (ch === -1) break;
          this.children[cur * 8 + oct] = ch;
        }
        cur = ch;
        depth++;
      }
    }

    // Consolidación multipolar bottom-up lineal (cero recursión)
    for (let n = this.count - 1; n >= 0; n--) {
      if (this.bodyIndex[n] !== -1) continue;
      let mSum = 0;
      let xSum = 0;
      let ySum = 0;
      let zSum = 0;
      const base = n * 8;

      for (let k = 0; k < 8; k++) {
        const ch = this.children[base + k]!;
        if (ch !== -1) {
          const cm = this.mass[ch]!;
          mSum += cm;
          xSum += this.comX[ch]! * cm;
          ySum += this.comY[ch]! * cm;
          zSum += this.comZ[ch]! * cm;
        }
      }

      this.mass[n] = mSum;
      if (mSum > 0) {
        const inv = 1.0 / mSum;
        this.comX[n] = xSum * inv;
        this.comY[n] = ySum * inv;
        this.comZ[n] = zSum * inv;
      }
    }
  }

  public computeRepulsion(
    nodeIndex: number,
    px: number,
    py: number,
    pz: number,
    mi: number,
    kr: number,
    epsR2: number,
    theta: number,
    outForces: Float32Array,
  ): void {
    let fx = 0;
    let fy = 0;
    let fz = 0;
    let sp = 0;
    this.traversalStack[sp++] = 0;

    while (sp > 0) {
      const n = this.traversalStack[--sp]!;
      const nm = this.mass[n]!;
      if (nm <= 0) continue;

      const bIdx = this.bodyIndex[n]!;
      if (bIdx === nodeIndex) continue;

      const dx = this.comX[n]! - px;
      const dy = this.comY[n]! - py;
      const dz = this.comZ[n]! - pz;
      const d2 = dx * dx + dy * dy + dz * dz;
      const d = Math.sqrt(d2) + 1e-4;

      if (bIdx !== -1 || (2.0 * this.halfSize[n]!) / d < theta) {
        const mag = (kr * mi * nm) / ((d2 + epsR2) * d);
        fx -= dx * mag;
        fy -= dy * mag;
        fz -= dz * mag;
      } else {
        const base = n * 8;
        for (let k = 0; k < 8; k++) {
          const ch = this.children[base + k]!;
          if (ch !== -1 && sp < 255) {
            this.traversalStack[sp++] = ch;
          }
        }
      }
    }

    const i3 = nodeIndex * 3;
    outForces[i3] = outForces[i3]! + fx;
    outForces[i3 + 1] = outForces[i3 + 1]! + fy;
    outForces[i3 + 2] = outForces[i3 + 2]! + fz;
  }

  /**
   * Consulta k-NN espacial reutilizando el Octree 3D para calcular `Recall@10` sin GC.
   */
  public findKNearest(
    queryIdx: number,
    positions: Float32Array,
    k: number,
    outIndices: Int32Array,
    outDistsSq: Float32Array,
  ): number {
    const qx = positions[queryIdx * 3]!;
    const qy = positions[queryIdx * 3 + 1]!;
    const qz = positions[queryIdx * 3 + 2]!;
    let found = 0;
    let maxD2 = Infinity;

    let sp = 0;
    this.traversalStack[sp++] = 0;

    while (sp > 0) {
      const n = this.traversalStack[--sp]!;
      if (this.mass[n]! <= 0) continue;

      const hs = this.halfSize[n]!;
      const dxB = Math.max(0, Math.abs(qx - this.cx[n]!) - hs);
      const dyB = Math.max(0, Math.abs(qy - this.cy[n]!) - hs);
      const dzB = Math.max(0, Math.abs(qz - this.cz[n]!) - hs);
      if (dxB * dxB + dyB * dyB + dzB * dzB >= maxD2) continue;

      const bIdx = this.bodyIndex[n]!;
      if (bIdx >= 0) {
        if (bIdx === queryIdx) continue;
        const dx = positions[bIdx * 3]! - qx;
        const dy = positions[bIdx * 3 + 1]! - qy;
        const dz = positions[bIdx * 3 + 2]! - qz;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < maxD2) {
          if (found < k) {
            outIndices[found] = bIdx;
            outDistsSq[found] = d2;
            found++;
          } else {
            let worst = 0;
            for (let j = 1; j < k; j++) {
              if (outDistsSq[j]! > outDistsSq[worst]!) worst = j;
            }
            outIndices[worst] = bIdx;
            outDistsSq[worst] = d2;
          }
          if (found === k) {
            maxD2 = outDistsSq[0]!;
            for (let j = 1; j < k; j++) {
              if (outDistsSq[j]! > maxD2) maxD2 = outDistsSq[j]!;
            }
          }
        }
      } else if (bIdx === -1) {
        const base = n * 8;
        for (let c = 0; c < 8; c++) {
          const ch = this.children[base + c]!;
          if (ch !== -1 && sp < 255) {
            this.traversalStack[sp++] = ch;
          }
        }
      }
    }

    return found;
  }
}
