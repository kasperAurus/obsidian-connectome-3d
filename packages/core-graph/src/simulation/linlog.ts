import {
  EdgeKindFlag,
  NodeFlag,
  type CsrAdjacency,
  type TopologySimConfig,
  type Vec3Tuple,
} from '../types';
import { updateClusterCentroids } from './heb';
import { applyPeripheralComponentPull } from './islands';
import type { FlatOctreePool } from './octree';

export interface LinLogSimulationState {
  nodeCount: number;
  realCount: number;
  edgeCount: number;
  countL1: number;
  countL0: number;

  positions: Float32Array;
  anchorPositions: Float32Array;
  forces: Float32Array;
  prevForces: Float32Array;
  masses: Float32Array;
  temperatures: Float32Array;
  nodeFlags: Uint8Array;

  edgeSources: Uint32Array;
  edgeTargets: Uint32Array;
  edgeWeights: Float32Array;
  edgeKindFlags: Uint8Array;

  clusterL1: Uint32Array;
  clusterL0: Uint32Array;
  centroidsL1: Float32Array;
  centroidsL0: Float32Array;
  vaultCenter: Vec3Tuple;

  fullCsr: CsrAdjacency;
  octree: FlatOctreePool;
  config: TopologySimConfig;

  globalSpeed: number;
  tick: number;
  maxTicks: number;
  calmTicks: number;
  isIncremental: boolean;
  state: 'running' | 'cooling' | 'settled';
}

export interface StepPhysicsResult {
  energy: number;
  maxDisp: number;
  state: 'running' | 'cooling' | 'settled';
}

/**
 * Ejecuta un tick Zero-GC del motor topológico:
 * 1. Repulsión Barnes-Hut 3D ponderada por masa `m_i * m_j`
 * 2. Atracción LinLog `k_a * w_ij * ln(1 + d) / (d + eps)`
 * 3. Gravedad central acotada + sesgo opcional `k_tax` + anclaje elástico incremental con migración
 * 4. Integrador adaptativo Swing / Traction (ForceAtlas2) escalado por temperatura `T_i`
 * 5. Enjambre exterior estrictamente asimétrico para Conceptos Futuros `[[?]]`
 * 6. Parada estricta a 0% CPU al alcanzar `settled`
 */
const MAX_ORBITAL_ZONES = 16;
const GOLDEN_ANGLE_ORBIT = Math.PI * (3 - Math.sqrt(5));
/** Radio envolvente de referencia para un grafo de ~4 000 nodos. */
const LAYOUT_BOUND_REF_NODES = 4000;
const LAYOUT_BOUND_REF_RADIUS = 360;
const zoneDirX = new Float32Array(MAX_ORBITAL_ZONES);
const zoneDirY = new Float32Array(MAX_ORBITAL_ZONES);
const zoneDirZ = new Float32Array(MAX_ORBITAL_ZONES);
const zoneFibX = new Float32Array(MAX_ORBITAL_ZONES);
const zoneFibY = new Float32Array(MAX_ORBITAL_ZONES);
const zoneFibZ = new Float32Array(MAX_ORBITAL_ZONES);
const zoneWeight = new Float32Array(MAX_ORBITAL_ZONES);
const zoneCount = new Float32Array(MAX_ORBITAL_ZONES);
const zoneOrder = new Int32Array(MAX_ORBITAL_ZONES);
const zoneTargetX = new Float32Array(MAX_ORBITAL_ZONES);
const zoneTargetY = new Float32Array(MAX_ORBITAL_ZONES);
const zoneTargetZ = new Float32Array(MAX_ORBITAL_ZONES);
const zoneSmallW = new Float32Array(MAX_ORBITAL_ZONES);
const zoneSmallAnchorX = new Float32Array(MAX_ORBITAL_ZONES);
const zoneSmallAnchorY = new Float32Array(MAX_ORBITAL_ZONES);
const zoneSmallAnchorZ = new Float32Array(MAX_ORBITAL_ZONES);
const zoneSmallAnchorW = new Float32Array(MAX_ORBITAL_ZONES);
const zoneL0Count = new Float32Array(64);
const zoneL0SmallW = new Float32Array(64);

function smoothstep01(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-8, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Peso suave [0,1] de comunidad pequeña: ~1 si está bajo 45 % de la media
 * o bajo 6 % del total de nodos, sin discontinuidad dura.
 */
export function classifySmallCommunityWeight(
  size: number,
  meanSize: number,
  totalNodes: number,
): number {
  const sz = Math.max(0, size);
  const mean = Math.max(1, meanSize);
  const total = Math.max(1, totalNodes);
  const byMean = 1 - smoothstep01(0.36 * mean, 0.54 * mean, sz);
  const byTotal = 1 - smoothstep01(0.045 * total, 0.075 * total, sz);
  return Math.max(byMean, byTotal);
}

export function fillSmallCommunityWeights(
  sizes: Float32Array,
  count: number,
  totalNodes: number,
  out: Float32Array,
): void {
  let nComm = 0;
  let sizeSum = 0;
  const k = Math.min(count, sizes.length, out.length);
  for (let c = 0; c < k; c++) {
    const sz = sizes[c] ?? 0;
    if (sz > 0) {
      nComm++;
      sizeSum += sz;
    }
  }
  const mean = sizeSum / Math.max(1, nComm);
  for (let c = 0; c < k; c++) {
    out[c] = classifySmallCommunityWeight(sizes[c] ?? 0, mean, totalNodes);
  }
}

/**
 * Radio intra-comunidad esperado a partir del tamaño (miembros o masa).
 * Escala con √n para conservar volumen esférico al combinar fuerzas L1/L0.
 */
export function expectedCommunityRadius(memberCount: number): number {
  const n = Math.max(1, memberCount);
  return 10.0 + 2.55 * Math.sqrt(n);
}

/**
 * Radio envolvente determinista del layout a partir de nodos y comunidades.
 * ~360 u para ~4 000 nodos; escala suave con n^(1/3) y con el número de zonas.
 */
export function computeLayoutBoundingRadius(nodeCount: number, communityCount: number): number {
  const n = Math.max(1, nodeCount);
  const k = Math.max(1, Math.min(MAX_ORBITAL_ZONES - 1, communityCount));
  const nScale = Math.pow(n / LAYOUT_BOUND_REF_NODES, 1 / 3);
  const kScale = Math.pow(k / 7, 0.35);
  const radius = LAYOUT_BOUND_REF_RADIUS * nScale * kScale;
  return Math.max(96, Math.min(720, radius));
}

/** Factor de cuerda mínima aproximado entre K puntos de Fibonacci sobre la esfera. */
function fibonacciMinChordFactor(communityCount: number): number {
  const k = Math.max(1, communityCount);
  if (k <= 1) return 2;
  const ang = Math.min(Math.PI, 2.35 / Math.sqrt(k));
  return Math.max(0.35, 2 * Math.sin(ang * 0.5));
}

/**
 * Radio de cáscara orbital: comunidades separadas por la suma de radios esperados
 * y acotado para que el envolvente quede cerca de `computeLayoutBoundingRadius`.
 * Determinista; no persigue `meanCentR` tick a tick.
 */
export function computeOrbitalShellRadius(
  nodeCount: number,
  communityCount: number,
  communitySizes?: Float32Array,
): number {
  const k = Math.max(1, Math.min(MAX_ORBITAL_ZONES - 1, communityCount));
  const bound = computeLayoutBoundingRadius(nodeCount, k);
  let maxCommR = expectedCommunityRadius(nodeCount / k);
  let sizeSum = 0;
  if (communitySizes) {
    maxCommR = 0;
    for (let c = 0; c < k; c++) {
      const sz = Math.max(1, communitySizes[c] ?? 1);
      sizeSum += sz;
      maxCommR = Math.max(maxCommR, expectedCommunityRadius(sz));
    }
    if (sizeSum <= 0) maxCommR = expectedCommunityRadius(nodeCount / k);
  }
  const packingShell = (2 * maxCommR + 8) / fibonacciMinChordFactor(k);
  const boundShell = Math.max(maxCommR * 1.35, bound - maxCommR);
  return Math.max(packingShell, boundShell);
}

/**
 * Calcula metas orbitales 3D para cada comunidad L1 cuando `kTax > 0`.
 * La cáscara usa un radio determinista derivado del tamaño del grafo
 * (nodos + comunidades; nunca `1.65 * meanCentR` recursivo) y mezcla la
 * dirección actual con una espiral de Fibonacci 3D determinista ordenada
 * por peso e ID, de modo que 3+ megaclusters ocupen X, Y y Z.
 * Zero-GC sobre buffers de módulo.
 */
export function computeOrbitalZoneTargets(
  countL1: number,
  centroidsL1: Float32Array,
  vaultCenter: Vec3Tuple,
  kTax: number,
  outX: Float32Array = zoneTargetX,
  outY: Float32Array = zoneTargetY,
  outZ: Float32Array = zoneTargetZ,
  communityWeights?: Float32Array,
  nodeCount?: number,
  communitySizes?: Float32Array,
  smallWeights?: Float32Array,
  smallRadialScale?: number,
  smallAnchorX?: Float32Array,
  smallAnchorY?: Float32Array,
  smallAnchorZ?: Float32Array,
): void {
  const K = Math.min(MAX_ORBITAL_ZONES - 1, Math.max(0, countL1));
  if (K === 0) return;

  const [vcX, vcY, vcZ] = vaultCenter;
  const kNorm = Math.min(1.0, kTax / 0.12);

  let weightSum = 0;
  for (let c = 0; c < K; c++) {
    zoneWeight[c] = communityWeights && c < communityWeights.length ? communityWeights[c]! : 1;
    weightSum += zoneWeight[c]!;
    zoneOrder[c] = c;
  }
  for (let i = 1; i < K; i++) {
    const id = zoneOrder[i]!;
    const w = zoneWeight[id]!;
    let j = i - 1;
    while (j >= 0) {
      const oid = zoneOrder[j]!;
      const ow = zoneWeight[oid]!;
      if (ow > w || (ow === w && oid < id)) break;
      zoneOrder[j + 1] = oid;
      j--;
    }
    zoneOrder[j + 1] = id;
  }

  for (let rank = 0; rank < K; rank++) {
    const c = zoneOrder[rank]!;
    const y = 1 - (2 * (rank + 0.5)) / Math.max(1, K);
    const rad = Math.sqrt(Math.max(0, 1 - y * y));
    const th = rank * GOLDEN_ANGLE_ORBIT;
    zoneFibX[c] = Math.cos(th) * rad;
    zoneFibY[c] = y;
    zoneFibZ[c] = Math.sin(th) * rad;
  }

  const fibBlend = 0.30 + 0.50 * kNorm;

  for (let c = 0; c < K; c++) {
    const c3 = c * 3;
    const dx = (centroidsL1[c3] ?? vcX) - vcX;
    const dy = (centroidsL1[c3 + 1] ?? vcY) - vcY;
    const dz = (centroidsL1[c3 + 2] ?? vcZ) - vcZ;
    const len = Math.hypot(dx, dy, dz);
    let dirX: number;
    let dirY: number;
    let dirZ: number;
    if (len > 1e-3) {
      dirX = dx / len;
      dirY = dy / len;
      dirZ = dz / len;
    } else {
      dirX = zoneFibX[c]!;
      dirY = zoneFibY[c]!;
      dirZ = zoneFibZ[c]!;
    }
    let nx = dirX * (1 - fibBlend) + zoneFibX[c]! * fibBlend;
    let ny = dirY * (1 - fibBlend) + zoneFibY[c]! * fibBlend;
    let nz = dirZ * (1 - fibBlend) + zoneFibZ[c]! * fibBlend;
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen > 1e-6) {
      nx /= nLen;
      ny /= nLen;
      nz /= nLen;
    } else {
      nx = zoneFibX[c]!;
      ny = zoneFibY[c]!;
      nz = zoneFibZ[c]!;
    }
    zoneDirX[c] = nx;
    zoneDirY[c] = ny;
    zoneDirZ[c] = nz;
  }

  const inferredNodes =
    nodeCount !== undefined && nodeCount > 0
      ? nodeCount
      : Math.max(K * 48, Math.round(weightSum > 0 ? weightSum : K * 48));
  const sizeSrc = communitySizes ?? communityWeights;
  const targetShellR = computeOrbitalShellRadius(inferredNodes, K, sizeSrc);
  const orbitalBlend = 0.16 + 0.52 * kNorm;
  const radialScale = Math.max(0.25, Math.min(1.20, smallRadialScale ?? 0.58));

  for (let c = 0; c < K; c++) {
    const c3 = c * 3;
    const cx = centroidsL1[c3] ?? vcX;
    const cy = centroidsL1[c3 + 1] ?? vcY;
    const cz = centroidsL1[c3 + 2] ?? vcZ;
    const smallW = smallWeights && c < smallWeights.length ? smallWeights[c]! : 0;
    let dirX = zoneDirX[c]!;
    let dirY = zoneDirY[c]!;
    let dirZ = zoneDirZ[c]!;
    let shellR = targetShellR;

    if (smallW > 1e-4) {
      const ax = smallAnchorX && c < smallAnchorX.length ? smallAnchorX[c]! : vcX;
      const ay = smallAnchorY && c < smallAnchorY.length ? smallAnchorY[c]! : vcY;
      const az = smallAnchorZ && c < smallAnchorZ.length ? smallAnchorZ[c]! : vcZ;
      let ix = ax - vcX;
      let iy = ay - vcY;
      let iz = az - vcZ;
      const iLen = Math.hypot(ix, iy, iz);
      if (iLen > 1e-3) {
        ix /= iLen;
        iy /= iLen;
        iz /= iLen;
      } else {
        ix = zoneFibX[c]!;
        iy = zoneFibY[c]!;
        iz = zoneFibZ[c]!;
      }
      // Mezcla ancla intersticial + Fibonacci para que los pequeños no colisionen.
      let nx = ix * 0.62 + zoneFibX[c]! * 0.38;
      let ny = iy * 0.62 + zoneFibY[c]! * 0.38;
      let nz = iz * 0.62 + zoneFibZ[c]! * 0.38;
      const nLen = Math.hypot(nx, ny, nz);
      if (nLen > 1e-6) {
        nx /= nLen;
        ny /= nLen;
        nz /= nLen;
      }
      dirX = dirX * (1 - smallW) + nx * smallW;
      dirY = dirY * (1 - smallW) + ny * smallW;
      dirZ = dirZ * (1 - smallW) + nz * smallW;
      const dLen = Math.hypot(dirX, dirY, dirZ) || 1;
      dirX /= dLen;
      dirY /= dLen;
      dirZ /= dLen;
      shellR = targetShellR * (1 - smallW + smallW * radialScale);
    }

    const sx = vcX + dirX * shellR;
    const sy = vcY + dirY * shellR;
    const sz = vcZ + dirZ * shellR;
    outX[c] = cx + (sx - cx) * orbitalBlend;
    outY[c] = cy + (sy - cy) * orbitalBlend;
    outZ[c] = cz + (sz - cz) * orbitalBlend;
  }
}

export function stepLinLogPhysics(st: LinLogSimulationState): StepPhysicsResult {
  const {
    nodeCount,
    realCount,
    edgeCount,
    positions,
    anchorPositions,
    forces,
    prevForces,
    masses,
    nodeFlags,
    temperatures,
    edgeSources,
    edgeTargets,
    edgeWeights,
    edgeKindFlags,
    clusterL1,
    centroidsL1,
    octree,
    config,
  } = st;

  forces.fill(0);
  octree.build(positions, masses, nodeFlags, nodeCount);

  const ka = config.ka;
  const kr = config.kr;
  const kg = config.kg;
  const kTax = config.ktax;
  const epsR2 = config.epsR * config.epsR;
  const theta = st.tick < 60 ? Math.max(config.thetaHot, config.thetaCold) : config.thetaCold;

  // 1. Repulsión de largo alcance Barnes-Hut 3D sobre nodos reales
  for (let i = 0; i < nodeCount; i++) {
    const fl = nodeFlags[i]!;
    if ((fl & NodeFlag.FUTURE) !== 0) continue;
    if (temperatures[i]! <= 0) continue;
    const i3 = i * 3;
    octree.computeRepulsion(
      i,
      positions[i3]!,
      positions[i3 + 1]!,
      positions[i3 + 2]!,
      masses[i]!,
      kr,
      epsR2,
      theta,
      forces,
    );
  }

  // 2. Atracción LinLog sobre aristas reales (excluye FUTURE_LINK y extremos FUTURE)
  for (let e = 0; e < edgeCount; e++) {
    if (((edgeKindFlags[e] ?? 0) & EdgeKindFlag.FUTURE_LINK) !== 0) continue;
    const u = edgeSources[e]!;
    const v = edgeTargets[e]!;
    if (
      ((nodeFlags[u] ?? 0) & NodeFlag.FUTURE) !== 0 ||
      ((nodeFlags[v] ?? 0) & NodeFlag.FUTURE) !== 0
    ) {
      continue;
    }

    const u3 = u * 3;
    const v3 = v * 3;
    const dx = positions[v3]! - positions[u3]!;
    const dy = positions[v3 + 1]! - positions[u3 + 1]!;
    const dz = positions[v3 + 2]! - positions[u3 + 2]!;
    const d = Math.hypot(dx, dy, dz);
    const factor = ka * edgeWeights[e]! * (Math.log1p(d) / (d + 1e-4));
    const fx = dx * factor;
    const fy = dy * factor;
    const fz = dz * factor;

    forces[u3] = forces[u3]! + fx;
    forces[u3 + 1] = forces[u3 + 1]! + fy;
    forces[u3 + 2] = forces[u3 + 2]! + fz;
    forces[v3] = forces[v3]! - fx;
    forces[v3 + 1] = forces[v3 + 1]! - fy;
    forces[v3 + 2] = forces[v3 + 2]! - fz;
  }

  // 3. Gravedad central acotada + sesgo taxonómico opcional + anclaje incremental
  const kAnchor = st.isIncremental ? config.kAnchor : 0.0;
  const migrationThreshold = 42.0;

  applyPeripheralComponentPull(
    nodeCount,
    positions,
    masses,
    nodeFlags,
    clusterL1,
    edgeSources,
    edgeTargets,
    edgeWeights,
    forces,
    st.vaultCenter,
  );

  const smallRadialScale = config.smallClusterRadialScale ?? 0.58;
  const smallCohesion = config.smallClusterCohesion ?? 1.55;

  if (kTax > 0 && st.countL1 > 0) {
    zoneWeight.fill(0);
    zoneCount.fill(0);
    zoneL0Count.fill(0);
    for (let i = 0; i < nodeCount; i++) {
      if (((nodeFlags[i] ?? 0) & NodeFlag.FUTURE) !== 0) continue;
      const c = clusterL1[i]!;
      if (c < MAX_ORBITAL_ZONES - 1) {
        zoneWeight[c] = zoneWeight[c]! + masses[i]!;
        zoneCount[c] = zoneCount[c]! + 1;
      }
      const c0 = st.clusterL0[i]!;
      if (c0 < zoneL0Count.length) zoneL0Count[c0] = zoneL0Count[c0]! + 1;
    }
    fillSmallCommunityWeights(zoneCount, Math.min(st.countL1, MAX_ORBITAL_ZONES - 1), realCount, zoneSmallW);
    fillSmallCommunityWeights(zoneL0Count, Math.min(st.countL0, zoneL0Count.length), realCount, zoneL0SmallW);

    zoneSmallAnchorX.fill(0);
    zoneSmallAnchorY.fill(0);
    zoneSmallAnchorZ.fill(0);
    zoneSmallAnchorW.fill(0);
    const [vcX0, vcY0, vcZ0] = st.vaultCenter;
    for (let e = 0; e < edgeCount; e++) {
      if (((edgeKindFlags[e] ?? 0) & EdgeKindFlag.FUTURE_LINK) !== 0) continue;
      const u = edgeSources[e]!;
      const v = edgeTargets[e]!;
      if (
        ((nodeFlags[u] ?? 0) & NodeFlag.FUTURE) !== 0 ||
        ((nodeFlags[v] ?? 0) & NodeFlag.FUTURE) !== 0
      ) {
        continue;
      }
      const cu = clusterL1[u]!;
      const cv = clusterL1[v]!;
      if (cu === cv || cu >= MAX_ORBITAL_ZONES - 1 || cv >= MAX_ORBITAL_ZONES - 1) continue;
      const wu = zoneSmallW[cu] ?? 0;
      const wv = zoneSmallW[cv] ?? 0;
      const w = edgeWeights[e]!;
      if (wu > 0.18 && wv < 0.45) {
        const c3 = cv * 3;
        zoneSmallAnchorX[cu] = zoneSmallAnchorX[cu]! + (centroidsL1[c3] ?? vcX0) * w;
        zoneSmallAnchorY[cu] = zoneSmallAnchorY[cu]! + (centroidsL1[c3 + 1] ?? vcY0) * w;
        zoneSmallAnchorZ[cu] = zoneSmallAnchorZ[cu]! + (centroidsL1[c3 + 2] ?? vcZ0) * w;
        zoneSmallAnchorW[cu] = zoneSmallAnchorW[cu]! + w;
      }
      if (wv > 0.18 && wu < 0.45) {
        const c3 = cu * 3;
        zoneSmallAnchorX[cv] = zoneSmallAnchorX[cv]! + (centroidsL1[c3] ?? vcX0) * w;
        zoneSmallAnchorY[cv] = zoneSmallAnchorY[cv]! + (centroidsL1[c3 + 1] ?? vcY0) * w;
        zoneSmallAnchorZ[cv] = zoneSmallAnchorZ[cv]! + (centroidsL1[c3 + 2] ?? vcZ0) * w;
        zoneSmallAnchorW[cv] = zoneSmallAnchorW[cv]! + w;
      }
    }
    for (let c = 0; c < Math.min(st.countL1, MAX_ORBITAL_ZONES - 1); c++) {
      const aw = zoneSmallAnchorW[c]!;
      if (aw > 1e-8) {
        zoneSmallAnchorX[c] = zoneSmallAnchorX[c]! / aw;
        zoneSmallAnchorY[c] = zoneSmallAnchorY[c]! / aw;
        zoneSmallAnchorZ[c] = zoneSmallAnchorZ[c]! / aw;
      } else {
        zoneSmallAnchorX[c] = vcX0;
        zoneSmallAnchorY[c] = vcY0;
        zoneSmallAnchorZ[c] = vcZ0;
      }
    }

    computeOrbitalZoneTargets(
      st.countL1,
      centroidsL1,
      st.vaultCenter,
      kTax,
      zoneTargetX,
      zoneTargetY,
      zoneTargetZ,
      zoneWeight,
      realCount,
      zoneCount,
      zoneSmallW,
      smallRadialScale,
      zoneSmallAnchorX,
      zoneSmallAnchorY,
      zoneSmallAnchorZ,
    );
  }

  let totalSwing = 0;
  let totalTraction = 0;

  for (let i = 0; i < nodeCount; i++) {
    if (((nodeFlags[i] ?? 0) & NodeFlag.FUTURE) !== 0) continue;

    const i3 = i * 3;
    const px = positions[i3]!;
    const py = positions[i3 + 1]!;
    const pz = positions[i3 + 2]!;
    const mi = masses[i]!;

    const r = Math.hypot(px, py, pz);
    const gMag = (kg * mi) / (r + 12.0);
    forces[i3] = forces[i3]! - px * gMag;
    forces[i3 + 1] = forces[i3 + 1]! - py * gMag;
    forces[i3 + 2] = forces[i3 + 2]! - pz * gMag;

    if (kTax > 0) {
      const c = clusterL1[i]!;
      if (c < st.countL1 && c < MAX_ORBITAL_ZONES - 1) {
        const c3 = c * 3;
        const coreX = centroidsL1[c3] ?? px;
        const coreY = centroidsL1[c3 + 1] ?? py;
        const coreZ = centroidsL1[c3 + 2] ?? pz;
        const dx = px - coreX;
        const dy = py - coreY;
        const dz = pz - coreZ;
        const dist = Math.hypot(dx, dy, dz);

        // Atracción isotrópica al núcleo esférico: los hubs se anclan dentro, no se expulsan.
        const isHub = ((nodeFlags[i] ?? 0) & NodeFlag.HUB) !== 0;
        const smallW = zoneSmallW[c] ?? 0;
        const hubBoost = isHub ? (smallW > 0.45 ? 1.18 : 1.38) : 1.0;
        const massFactor = 0.82 + 0.48 * Math.min(3.0, Math.log1p(mi));
        const cohesion = 1 + (smallCohesion - 1) * smallW;
        const pull = kTax * massFactor * hubBoost * cohesion;
        let tfx = (coreX - px) * pull;
        let tfy = (coreY - py) * pull;
        let tfz = (coreZ - pz) * pull;

        // Cáscara local suave: conserva volumen esférico intra-comunidad sin estirar el rayo radial.
        const kNormLocal = Math.min(1.0, kTax / 0.12);
        let localShell = expectedCommunityRadius(Math.max(1, zoneCount[c]!));
        localShell *= 1 - 0.28 * smallW;
        if (dist > 1e-4) {
          const radialErr = dist - localShell;
          let shellGain = kTax * (0.18 + 0.28 * kNormLocal) * (1 + 0.55 * smallW);
          // Halo de grandes: periféricos se sostienen en cáscara esférica; hubs quedan en el núcleo.
          if (smallW < 0.40 && !isHub && dist > localShell * 0.58) {
            shellGain *= 1.12;
          }
          tfx -= (dx / dist) * radialErr * shellGain;
          tfy -= (dy / dist) * radialErr * shellGain;
          tfz -= (dz / dist) * radialErr * shellGain;
        }

        const tfMag = Math.hypot(tfx, tfy, tfz);
        if (tfMag > 18.0) {
          const sc = 18.0 / tfMag;
          tfx *= sc;
          tfy *= sc;
          tfz *= sc;
        }
        forces[i3] = forces[i3]! + tfx;
        forces[i3 + 1] = forces[i3 + 1]! + tfy;
        forces[i3 + 2] = forces[i3 + 2]! + tfz;

        // Traslación rígida de la comunidad hacia su sector orbital (misma fuerza para todos los miembros).
        const kNorm = Math.min(1.0, kTax / 0.12);
        const orbitGain = kTax * (0.70 + 0.90 * kNorm);
        let ofx = (zoneTargetX[c]! - coreX) * orbitGain;
        let ofy = (zoneTargetY[c]! - coreY) * orbitGain;
        let ofz = (zoneTargetZ[c]! - coreZ) * orbitGain;
        const ofMag = Math.hypot(ofx, ofy, ofz);
        if (ofMag > 10.0) {
          const sc = 10.0 / ofMag;
          ofx *= sc;
          ofy *= sc;
          ofz *= sc;
        }
        forces[i3] = forces[i3]! + ofx;
        forces[i3 + 1] = forces[i3 + 1]! + ofy;
        forces[i3 + 2] = forces[i3 + 2]! + ofz;
      }

      const c0 = st.clusterL0[i]!;
      if (c0 < st.countL0 && c0 * 3 + 2 < st.centroidsL0.length) {
        const l0Small = c0 < zoneL0SmallW.length ? zoneL0SmallW[c0]! : 0;
        const l0Pull = kTax * (0.16 + 0.22 * Math.min(1.0, kTax / 0.12)) * (1 + (smallCohesion - 1) * 0.65 * l0Small);
        let lfx = (st.centroidsL0[c0 * 3]! - px) * l0Pull;
        let lfy = (st.centroidsL0[c0 * 3 + 1]! - py) * l0Pull;
        let lfz = (st.centroidsL0[c0 * 3 + 2]! - pz) * l0Pull;
        const lfMag = Math.hypot(lfx, lfy, lfz);
        if (lfMag > 8.0) {
          const sc = 8.0 / lfMag;
          lfx *= sc;
          lfy *= sc;
          lfz *= sc;
        }
        forces[i3] = forces[i3]! + lfx;
        forces[i3 + 1] = forces[i3 + 1]! + lfy;
        forces[i3 + 2] = forces[i3 + 2]! + lfz;
      }
    }

    const ti = temperatures[i]!;
    if (kAnchor > 0 && ti > 0 && ti < 0.99) {
      const fUnanchored = Math.hypot(forces[i3]!, forces[i3 + 1]!, forces[i3 + 2]!);
      if (fUnanchored > migrationThreshold) {
        // Tensión legítima de cambio de zona: recalentar y liberar anclaje
        temperatures[i] = Math.max(ti, 0.75);
      } else {
        const aStr = kAnchor * (1.0 - ti);
        forces[i3] = forces[i3]! - (px - anchorPositions[i3]!) * aStr;
        forces[i3 + 1] = forces[i3 + 1]! - (py - anchorPositions[i3 + 1]!) * aStr;
        forces[i3 + 2] = forces[i3 + 2]! - (pz - anchorPositions[i3 + 2]!) * aStr;
      }
    }

    const fx = forces[i3]!;
    const fy = forces[i3 + 1]!;
    const fz = forces[i3 + 2]!;
    const pfx = prevForces[i3]!;
    const pfy = prevForces[i3 + 1]!;
    const pfz = prevForces[i3 + 2]!;

    const sw = Math.hypot(fx - pfx, fy - pfy, fz - pfz);
    const tr = 0.5 * Math.hypot(fx + pfx, fy + pfy, fz + pfz);
    totalSwing += mi * sw;
    totalTraction += mi * tr;
  }

  // 4. Integrador adaptativo Swing / Traction (ForceAtlas2)
  const targetSpeed = totalTraction / (totalSwing + 1e-4);
  st.globalSpeed = Math.min(
    1.5 * st.globalSpeed,
    Math.min(4.0, Math.max(0.05, targetSpeed)),
  );

  let energySum = 0;
  let maxDisp = 0;
  const maxD = config.maxDisp;
  const coolingRate = st.isIncremental ? 0.965 : 0.985;

  for (let i = 0; i < nodeCount; i++) {
    const fl = nodeFlags[i]!;
    if ((fl & NodeFlag.FUTURE) !== 0) continue;
    const ti = temperatures[i]!;
    if ((fl & NodeFlag.PINNED) !== 0 || ti <= 0) continue;

    const i3 = i * 3;
    const fx = forces[i3]!;
    const fy = forces[i3 + 1]!;
    const fz = forces[i3 + 2]!;
    const sw = Math.hypot(
      fx - prevForces[i3]!,
      fy - prevForces[i3 + 1]!,
      fz - prevForces[i3 + 2]!,
    );
    const eta = (st.globalSpeed / (1.0 + st.globalSpeed * Math.sqrt(sw))) * ti;

    let dx = fx * eta;
    let dy = fy * eta;
    let dz = fz * eta;
    const d = Math.hypot(dx, dy, dz);
    if (d > maxD) {
      const sc = maxD / d;
      dx *= sc;
      dy *= sc;
      dz *= sc;
    }

    positions[i3] = positions[i3]! + dx;
    positions[i3 + 1] = positions[i3 + 1]! + dy;
    positions[i3 + 2] = positions[i3 + 2]! + dz;

    const d2 = dx * dx + dy * dy + dz * dz;
    energySum += d2;
    if (d > maxDisp) maxDisp = d;

    prevForces[i3] = fx;
    prevForces[i3 + 1] = fy;
    prevForces[i3 + 2] = fz;
    temperatures[i] = ti * coolingRate;
  }

  // 5. Enjambre exterior estrictamente asimétrico para Conceptos Futuros [[?]]
  const { vaultCenter } = updateClusterCentroids(
    nodeCount,
    positions,
    nodeFlags,
    clusterL1,
    st.clusterL0,
    st.countL1,
    st.countL0,
    centroidsL1,
    st.centroidsL0,
  );
  st.vaultCenter = vaultCenter;

  const [vcX, vcY, vcZ] = vaultCenter;
  if (realCount < nodeCount) {
    let rSum = 0;
    for (let i = 0; i < nodeCount; i++) {
      if (((nodeFlags[i] ?? 0) & NodeFlag.FUTURE) !== 0) continue;
      const i3 = i * 3;
      rSum += Math.hypot(positions[i3]! - vcX, positions[i3 + 1]! - vcY, positions[i3 + 2]! - vcZ);
    }
    const meanR = rSum / Math.max(1, realCount);
    const rExt = meanR + 26;
    const swarmCx = vcX + rExt;
    const swarmCy = vcY + rExt * 0.18;
    const swarmCz = vcZ - rExt * 0.10;

    const { offsets, neighbors } = st.fullCsr;
    for (let f = 0; f < nodeCount; f++) {
      const fl = nodeFlags[f]!;
      if ((fl & NodeFlag.FUTURE) === 0 || (fl & NodeFlag.PINNED) !== 0) continue;

      let ux = 0;
      let uy = 0;
      let uz = 0;
      const start = offsets[f]!;
      const end = offsets[f + 1]!;
      for (let k = start; k < end; k++) {
        const inv = neighbors[k]!;
        if (((nodeFlags[inv] ?? 0) & NodeFlag.FUTURE) !== 0) continue;
        ux += positions[inv * 3]! - vcX;
        uy += positions[inv * 3 + 1]! - vcY;
        uz += positions[inv * 3 + 2]! - vcZ;
      }

      const uLen = Math.hypot(ux, uy, uz) + 1e-4;
      const tx = swarmCx + (ux / uLen) * 16.0;
      const ty = swarmCy + (uy / uLen) * 14.0;
      const tz = swarmCz + (uz / uLen) * 14.0;
      const f3 = f * 3;
      positions[f3] = positions[f3]! + (tx - positions[f3]!) * 0.12;
      positions[f3 + 1] = positions[f3 + 1]! + (ty - positions[f3 + 1]!) * 0.12;
      positions[f3 + 2] = positions[f3 + 2]! + (tz - positions[f3 + 2]!) * 0.12;
    }
  }

  // 6. Condición de parada estricta (0% CPU en reposo)
  st.tick++;
  const meanEnergy = energySum / Math.max(1, realCount);
  if (meanEnergy < 1e-3 && maxDisp < 0.04) {
    st.calmTicks++;
  } else {
    st.calmTicks = 0;
  }

  if (st.calmTicks >= 12 || st.tick >= st.maxTicks) {
    st.state = 'settled';
  } else if (st.tick > st.maxTicks * 0.65) {
    st.state = 'cooling';
  } else {
    st.state = 'running';
  }

  return { energy: meanEnergy, maxDisp, state: st.state };
}
