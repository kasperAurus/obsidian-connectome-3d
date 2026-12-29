import {
  EdgeKindFlag,
  NodeFlag,
  type CsrAdjacency,
  type TopologySimConfig,
  type Vec3Tuple,
} from '../types';
import { updateClusterCentroids } from './heb';
import type { GalacticArmPlan } from './galactic';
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
  galacticPlan?: GalacticArmPlan;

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
  const isGalactic = config.layoutMode === 'galactic';
  const gPlan = st.galacticPlan;
  const gArmArr = gPlan?.clusterArm;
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
    // En modo galáctico:
    // - Mismo campo o mismo brazo espiral -> 85–100% tracción (forma brazos continuos trenzados)
    // - Brazos distintos -> 20% tracción (evita que tiren en contradicción a través del vacío inter-brazo)
    let crossScale = 1.0;
    if (isGalactic && gArmArr) {
      const cu = clusterL1[u]!;
      const cv = clusterL1[v]!;
      if (cu !== cv) {
        const au = cu < gArmArr.length ? gArmArr[cu]! : -1;
        const av = cv < gArmArr.length ? gArmArr[cv]! : -1;
        if (au >= 0 && av >= 0 && au !== av) {
          crossScale = 0.20;
        } else {
          crossScale = 0.85;
        }
      }
    }
    const factor = ka * crossScale * edgeWeights[e]! * (Math.log1p(d) / (d + 1e-4));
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

  // 3. Gravedad central acotada + sesgo taxonómico + potencial galáctico espiral ortogonal + anclaje incremental
  const kAnchor = st.isIncremental ? config.kAnchor : 0.0;
  const migrationThreshold = 42.0;
  const numArms = gPlan?.numArms ?? (Math.max(1, st.countL1) >= 6 ? 3 : 2);
  const armStepAngle = (Math.PI * 2) / Math.max(1, numArms);
  const spiralTightness = gPlan?.spiralTightness ?? 2.35;
  const spiralScaleR = gPlan?.spiralScaleR ?? 44.0;
  const gRadArr = gPlan?.clusterRadius;
  const gL0Off = gPlan?.l0RadialOffset;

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
    const gMag = (kg * (isGalactic ? 0.35 : 1.0) * mi) / (r + 12.0);
    forces[i3] = forces[i3]! - px * gMag;
    forces[i3 + 1] = forces[i3 + 1]! - py * gMag;
    forces[i3 + 2] = forces[i3 + 2]! - pz * gMag;

    if (isGalactic && gArmArr && gRadArr) {
      // Base cilíndrico-espiral ORTOGONAL (e_r ⊥ e_theta ⊥ e_z):
      // Ninguna fuerza compite contra la otra; los campos hermanos fluyen en serie a lo largo del mismo brazo.
      const c = clusterL1[i]!;
      const arm = c < gArmArr.length ? gArmArr[c]! : 0;
      const rXy = Math.hypot(px, py);

      if (arm < 0) {
        // Bulbo central (campo puente de mayor centralidad multi-dominio)
        const kBulgeXY = 0.13;
        forces[i3] = forces[i3]! - px * kBulgeXY;
        forces[i3 + 1] = forces[i3 + 1]! - py * kBulgeXY;
        forces[i3 + 2] = forces[i3 + 2]! - pz * 0.14;
      } else {
        const s0 = st.clusterL0[i] ?? 0;
        const l0Off = gL0Off && s0 < gL0Off.length ? gL0Off[s0]! : 0;
        const rBase = c < gRadArr.length ? gRadArr[c]! : 100.0;
        const rNodeTarget = Math.max(38.0, rBase + l0Off);

        // 1) Componente puramente RADIAL (e_r): sitúa cada campo y sub-cúmulo L0 en su tramo del brazo
        const safeR = Math.max(1.0, rXy);
        const ux = px / safeR;
        const uy = py / safeR;
        const radialErr = rNodeTarget - rXy;
        const kRadial = 0.095;
        forces[i3] = forces[i3]! + ux * radialErr * kRadial;
        forces[i3 + 1] = forces[i3 + 1]! + uy * radialErr * kRadial;

        // 2) Componente puramente TANGENCIAL (e_theta ⊥ e_r): canaliza suavemente sobre la curva logarítmica
        const curTheta = Math.atan2(py, px);
        const ridgeTheta = arm * armStepAngle + spiralTightness * Math.log(1.0 + safeR / spiralScaleR);
        let dTheta = ridgeTheta - curTheta;
        while (dTheta > Math.PI) dTheta -= Math.PI * 2;
        while (dTheta < -Math.PI) dTheta += Math.PI * 2;
        // Sin saturar en pi: usar ángulo directo suavizado para evitar puntos de estancamiento opuestos
        const arcErr = dTheta * Math.min(safeR, 140.0);
        const kChannel = 0.24;
        forces[i3] = forces[i3]! - uy * arcErr * kChannel;
        forces[i3 + 1] = forces[i3 + 1]! + ux * arcErr * kChannel;

        // 3) Componente puramente VERTICAL (e_z ⊥ disco): disco oblato 3D con alabeo cósmico suave
        const warpFactor = Math.max(0, Math.min(1, (rXy - 65.0) / 115.0));
        const warpZ = 9.0 * Math.sin(2.0 * curTheta) * warpFactor;
        const diskTightness = 0.16 + 0.24 * (1.0 - Math.exp(-rXy / 44.0));
        forces[i3 + 2] = forces[i3 + 2]! + (warpZ - pz) * diskTightness;
      }
    } else if (kTax > 0) {
      const c = clusterL1[i]!;
      const c3 = c * 3;
      if (c3 + 2 < centroidsL1.length) {
        forces[i3] = forces[i3]! + (centroidsL1[c3]! - px) * kTax;
        forces[i3 + 1] = forces[i3 + 1]! + (centroidsL1[c3 + 1]! - py) * kTax;
        forces[i3 + 2] = forces[i3 + 2]! + (centroidsL1[c3 + 2]! - pz) * kTax;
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
    const rExt = Math.max(120, (rSum / Math.max(1, realCount)) * 1.95);
    const swarmCx = vcX + rExt;
    const swarmCy = vcY + rExt * 0.25;
    const swarmCz = vcZ - rExt * 0.15;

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
      const tx = swarmCx + (ux / uLen) * 28.0;
      const ty = swarmCy + (uy / uLen) * 22.0;
      const tz = swarmCz + (uz / uLen) * 24.0;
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
