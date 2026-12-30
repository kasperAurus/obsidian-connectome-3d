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
const zoneDirX = new Float32Array(MAX_ORBITAL_ZONES);
const zoneDirY = new Float32Array(MAX_ORBITAL_ZONES);
const zoneDirZ = new Float32Array(MAX_ORBITAL_ZONES);
const zonePushX = new Float32Array(MAX_ORBITAL_ZONES);
const zonePushY = new Float32Array(MAX_ORBITAL_ZONES);
const zonePushZ = new Float32Array(MAX_ORBITAL_ZONES);
const zoneTargetX = new Float32Array(MAX_ORBITAL_ZONES);
const zoneTargetY = new Float32Array(MAX_ORBITAL_ZONES);
const zoneTargetZ = new Float32Array(MAX_ORBITAL_ZONES);

/**
 * Calcula metas orbitales 3D separadas en cáscara esférica para cada comunidad L1
 * cuando `kTax > 0`, evitando el colapso de zonas entre sí y potenciando una zonificación
 * orbital marcada al subir `k_tax` hasta 0.120. Zero-GC sobre buffers de módulo.
 */
export function computeOrbitalZoneTargets(
  countL1: number,
  centroidsL1: Float32Array,
  vaultCenter: Vec3Tuple,
  kTax: number,
  outX: Float32Array = zoneTargetX,
  outY: Float32Array = zoneTargetY,
  outZ: Float32Array = zoneTargetZ,
): void {
  const K = Math.min(MAX_ORBITAL_ZONES - 1, Math.max(0, countL1));
  if (K === 0) return;

  const [vcX, vcY, vcZ] = vaultCenter;
  let rSum = 0;
  let active = 0;

  for (let c = 0; c < K; c++) {
    const c3 = c * 3;
    const dx = (centroidsL1[c3] ?? vcX) - vcX;
    const dy = (centroidsL1[c3 + 1] ?? vcY) - vcY;
    const dz = (centroidsL1[c3 + 2] ?? vcZ) - vcZ;
    const len = Math.hypot(dx, dy, dz);
    if (len > 1e-3) {
      zoneDirX[c] = dx / len;
      zoneDirY[c] = dy / len;
      zoneDirZ[c] = dz / len;
      rSum += len;
      active++;
    } else {
      // Dirección Fibonacci determinista si un centroide nace colapsado en el núcleo
      const y = 1 - (2 * (c + 0.5)) / Math.max(1, K);
      const rad = Math.sqrt(Math.max(0, 1 - y * y));
      const th = c * GOLDEN_ANGLE_ORBIT;
      zoneDirX[c] = Math.cos(th) * rad;
      zoneDirY[c] = y;
      zoneDirZ[c] = Math.sin(th) * rad;
    }
  }

  // Separación angular inter-zona sobre la esfera unitaria (O(K^2), K <= 15)
  const sepWeight = Math.min(1.0, kTax / 0.06) * 0.42;
  if (K > 1 && sepWeight > 1e-5) {
    zonePushX.fill(0, 0, K);
    zonePushY.fill(0, 0, K);
    zonePushZ.fill(0, 0, K);
    for (let a = 0; a < K; a++) {
      const ax = zoneDirX[a]!;
      const ay = zoneDirY[a]!;
      const az = zoneDirZ[a]!;
      for (let b = a + 1; b < K; b++) {
        const dx = ax - zoneDirX[b]!;
        const dy = ay - zoneDirY[b]!;
        const dz = az - zoneDirZ[b]!;
        const d2 = dx * dx + dy * dy + dz * dz + 0.08;
        const inv = sepWeight / d2;
        zonePushX[a] = zonePushX[a]! + dx * inv;
        zonePushY[a] = zonePushY[a]! + dy * inv;
        zonePushZ[a] = zonePushZ[a]! + dz * inv;
        zonePushX[b] = zonePushX[b]! - dx * inv;
        zonePushY[b] = zonePushY[b]! - dy * inv;
        zonePushZ[b] = zonePushZ[b]! - dz * inv;
      }
    }
    for (let c = 0; c < K; c++) {
      const nx = zoneDirX[c]! + zonePushX[c]!;
      const ny = zoneDirY[c]! + zonePushY[c]!;
      const nz = zoneDirZ[c]! + zonePushZ[c]!;
      const nLen = Math.hypot(nx, ny, nz);
      if (nLen > 1e-6) {
        zoneDirX[c] = nx / nLen;
        zoneDirY[c] = ny / nLen;
        zoneDirZ[c] = nz / nLen;
      }
    }
  }

  const meanCentR = Math.max(30, active > 0 ? rSum / active : 48);
  const kNorm = Math.min(1.0, kTax / 0.12);
  const targetShellR = meanCentR * (1.0 + 0.65 * kNorm);
  const orbitalBlend = 0.14 + 0.56 * kNorm;

  for (let c = 0; c < K; c++) {
    const c3 = c * 3;
    const cx = centroidsL1[c3] ?? vcX;
    const cy = centroidsL1[c3 + 1] ?? vcY;
    const cz = centroidsL1[c3 + 2] ?? vcZ;
    const sx = vcX + zoneDirX[c]! * targetShellR;
    const sy = vcY + zoneDirY[c]! * targetShellR;
    const sz = vcZ + zoneDirZ[c]! * targetShellR;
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

  if (kTax > 0 && st.countL1 > 0) {
    computeOrbitalZoneTargets(st.countL1, centroidsL1, st.vaultCenter, kTax);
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
        // Atracción escalada por masa: hubs anclan sectores orbitales diferenciados alrededor del núcleo
        const massFactor = 0.75 + 0.45 * Math.min(3.0, Math.log1p(mi));
        const pull = kTax * massFactor;
        let tfx = (zoneTargetX[c]! - px) * pull;
        let tfy = (zoneTargetY[c]! - py) * pull;
        let tfz = (zoneTargetZ[c]! - pz) * pull;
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
