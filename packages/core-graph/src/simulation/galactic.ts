/**
 * Planificación espectral de brazos espirales galácticos a partir de la matriz real de afinidad
 * inter-comunidad `W_ab` de Leiden (cero contradicción entre conglomerados y geometría espiral):
 *
 * 1. Selecciona el bulbo galáctico por centralidad real de puentes inter-campo (no solo tamaño).
 * 2. Ordena los campos restantes por afinidad espectral (Fiedler / vecindario máximo) y los
 *    particiona en 2–3 brazos contiguos, de modo que campos fuertemente enlazados compartan
 *    el MISMO brazo espiral en vez de tirar en direcciones opuestas.
 * 3. Dentro de cada brazo, ordena sus campos desde el interior (mayor tráfico con el bulbo)
 *    hacia la punta exterior (más especializados), y distribuye sus sub-núcleos `L0` en serie
 *    a lo largo de la curva logarítmica `theta(r) = theta_arm + b * ln(1 + r / r_0)`.
 */

export interface GalacticArmPlan {
  numClusters: number;
  numArms: number;
  bulgeCluster: number;
  /** Brazo asignado a cada campo L1 (-1 = bulbo central, 0..numArms-1 = brazo espiral). */
  clusterArm: Int32Array;
  /** Radio objetivo en el plano galáctico XY para cada campo L1. */
  clusterRadius: Float32Array;
  /** Desfase radial suave por sub-comunidad L0 para alinear sub-cúmulos a lo largo del brazo. */
  l0RadialOffset: Float32Array;
  /** Constantes de la espiral logarítmica. */
  spiralTightness: number;
  spiralScaleR: number;
}

export function computeGalacticArmPlan(
  countL1: number,
  countL0: number,
  realCount: number,
  realNodeIndices: Uint32Array,
  clusterL1: Uint32Array,
  clusterL0: Uint32Array,
  realAdjOffsets: Uint32Array,
  realAdjNeighbors: Uint32Array,
  realAdjWeights: Float32Array,
): GalacticArmPlan {
  const K = Math.max(1, countL1);
  const clusterArm = new Int32Array(K);
  const clusterRadius = new Float32Array(K);
  const l0RadialOffset = new Float32Array(Math.max(1, countL0));
  const spiralTightness = 2.35;
  const spiralScaleR = 44.0;

  if (K <= 2) {
    for (let c = 0; c < K; c++) {
      clusterArm[c] = c === 0 ? -1 : 0;
      clusterRadius[c] = c === 0 ? 0 : 75;
    }
    return {
      numClusters: K,
      numArms: 1,
      bulgeCluster: 0,
      clusterArm,
      clusterRadius,
      l0RadialOffset,
      spiralTightness,
      spiralScaleR,
    };
  }

  // 1. Construir matriz simétrica de tráfico real inter-comunidad W_ab y tamaños
  const sizes = new Float32Array(K);
  const crossW = new Float32Array(K * K);
  const totalCross = new Float32Array(K);
  const totalDeg = new Float32Array(K);

  for (let ru = 0; ru < realCount; ru++) {
    const gu = realNodeIndices[ru]!;
    const cu = clusterL1[gu]!;
    if (cu >= K) continue;
    sizes[cu] = sizes[cu]! + 1;
    const s = realAdjOffsets[ru]!;
    const e = realAdjOffsets[ru + 1]!;
    for (let k = s; k < e; k++) {
      const rv = realAdjNeighbors[k]!;
      const gv = realNodeIndices[rv]!;
      const cv = clusterL1[gv]!;
      if (cv >= K) continue;
      const w = realAdjWeights[k]!;
      totalDeg[cu] = totalDeg[cu]! + w;
      if (cu !== cv) {
        crossW[cu * K + cv] = crossW[cu * K + cv]! + w;
        totalCross[cu] = totalCross[cu]! + w;
      }
    }
  }

  // Afinidad normalizada T_ab = W_ab / sqrt(deg_a * deg_b)
  const T = new Float32Array(K * K);
  for (let a = 0; a < K; a++) {
    for (let b = 0; b < K; b++) {
      if (a === b) continue;
      const denom = Math.sqrt(Math.max(1e-6, totalDeg[a]! * totalDeg[b]!));
      T[a * K + b] = crossW[a * K + b]! / denom;
    }
  }

  // 2. Elegir bulbo galáctico: campo con mayor centralidad puente multi-dominio (cuando K >= 5)
  let bulgeCluster = -1;
  if (K >= 5) {
    let bestScore = -1;
    for (let a = 0; a < K; a++) {
      if (sizes[a]! <= 0) continue;
      // Combina volumen puente + diversidad de conexiones con el resto de campos
      let partners = 0;
      for (let b = 0; b < K; b++) {
        if (b !== a && T[a * K + b]! > 0.008) partners++;
      }
      const bridgeScore = (totalCross[a]! / Math.pow(sizes[a]! + 10, 0.45)) * (0.6 + 0.15 * partners);
      if (bridgeScore > bestScore) {
        bestScore = bridgeScore;
        bulgeCluster = a;
      }
    }
  }

  const outerClusters: number[] = [];
  for (let c = 0; c < K; c++) {
    if (c !== bulgeCluster) outerClusters.push(c);
  }

  const M = outerClusters.length;
  const numArms = M >= 6 ? 3 : 2;

  // 3. Ordenar `outerClusters` por afinidad espectral (recorrido de máxima afinidad + refinamiento 2-opt)
  // para que campos hermanos en topología queden contiguos y caigan en el MISMO brazo espiral.
  const ordered: number[] = [];
  if (M > 0) {
    const used = new Uint8Array(M);
    // Iniciar en el campo más especializado (menor afinidad total externa -> extremo natural de un brazo)
    let startIdx = 0;
    let minAff = Infinity;
    for (let i = 0; i < M; i++) {
      const a = outerClusters[i]!;
      let sum = 0;
      for (let j = 0; j < M; j++) {
        if (i !== j) sum += T[a * K + outerClusters[j]!]!;
      }
      if (sum < minAff) {
        minAff = sum;
        startIdx = i;
      }
    }
    ordered.push(outerClusters[startIdx]!);
    used[startIdx] = 1;

    while (ordered.length < M) {
      const last = ordered[ordered.length - 1]!;
      let bestJ = -1;
      let bestT = -1;
      for (let j = 0; j < M; j++) {
        if (used[j]) continue;
        const cand = outerClusters[j]!;
        const aff = T[last * K + cand]!;
        if (aff > bestT) {
          bestT = aff;
          bestJ = j;
        }
      }
      if (bestJ < 0) {
        for (let j = 0; j < M; j++) {
          if (!used[j]) {
            bestJ = j;
            break;
          }
        }
      }
      used[bestJ] = 1;
      ordered.push(outerClusters[bestJ]!);
    }

    // Refinamiento 2-opt para maximizar la afinidad adyacente a lo largo de la cadena
    for (let pass = 0; pass < 4; pass++) {
      let improved = false;
      for (let i = 0; i < M - 2; i++) {
        for (let j = i + 2; j < M; j++) {
          const a = ordered[i]!;
          const b = ordered[i + 1]!;
          const c = ordered[j]!;
          const d = j + 1 < M ? ordered[j + 1]! : -1;
          const curScore = T[a * K + b]! + (d >= 0 ? T[c * K + d]! : 0);
          const newScore = T[a * K + c]! + (d >= 0 ? T[b * K + d]! : 0);
          if (newScore > curScore + 1e-6) {
            let l = i + 1;
            let r = j;
            while (l < r) {
              const tmp = ordered[l]!;
              ordered[l] = ordered[r]!;
              ordered[r] = tmp;
              l++;
              r--;
            }
            improved = true;
          }
        }
      }
      if (!improved) break;
    }
  }

  // 4. Particionar la cadena ordenada en `numArms` bloques contiguos (1 brazo = 1 linaje semántico)
  // y ordenar cada brazo de interior (mayor afinidad al bulbo/resto) -> exterior (más especializado).
  if (bulgeCluster >= 0) {
    clusterArm[bulgeCluster] = -1;
    clusterRadius[bulgeCluster] = 0;
  }

  const armGroups: number[][] = Array.from({ length: numArms }, () => []);
  for (let idx = 0; idx < M; idx++) {
    const arm = Math.min(numArms - 1, Math.floor((idx * numArms) / M));
    armGroups[arm]!.push(ordered[idx]!);
  }

  for (let arm = 0; arm < numArms; arm++) {
    const group = armGroups[arm]!;
    // Ordenar dentro del brazo: mayor afinidad con el bulbo (y otros brazos) cerca del centro,
    // más autónomo/especializado hacia la punta exterior del brazo espiral.
    group.sort((a, b) => {
      const pullA =
        (bulgeCluster >= 0 ? T[a * K + bulgeCluster]! * 2.2 : 0) +
        totalCross[a]! / Math.max(1, totalDeg[a]!);
      const pullB =
        (bulgeCluster >= 0 ? T[b * K + bulgeCluster]! * 2.2 : 0) +
        totalCross[b]! / Math.max(1, totalDeg[b]!);
      return pullB - pullA;
    });

    const gLen = group.length;
    for (let rank = 0; rank < gLen; rank++) {
      const c = group[rank]!;
      clusterArm[c] = arm;
      const frac = gLen > 1 ? rank / (gLen - 1) : 0.45;
      // Distribución radial progresiva y aireada (58u -> 178u) con espacio real por campo
      clusterRadius[c] = 58.0 + frac * 118.0;
    }
  }

  // 5. Desfases radiales suaves por sub-comunidad L0 dentro de su campo L1
  // (alinea sub-núcleos en serie a lo largo del segmento espiral del campo)
  const l0ToL1 = new Int32Array(Math.max(1, countL0));
  l0ToL1.fill(-1);
  const l0Size = new Uint32Array(Math.max(1, countL0));
  for (let ru = 0; ru < realCount; ru++) {
    const gu = realNodeIndices[ru]!;
    const s0 = clusterL0[gu] ?? 0;
    if (s0 < countL0) {
      l0ToL1[s0] = clusterL1[gu] ?? 0;
      l0Size[s0] = l0Size[s0]! + 1;
    }
  }

  const l0ByL1: number[][] = Array.from({ length: K }, () => []);
  for (let s0 = 0; s0 < countL0; s0++) {
    const c1 = l0ToL1[s0]!;
    if (c1 >= 0 && c1 < K && l0Size[s0]! > 0) {
      l0ByL1[c1]!.push(s0);
    }
  }
  for (let c1 = 0; c1 < K; c1++) {
    const subs = l0ByL1[c1]!;
    subs.sort((a, b) => l0Size[b]! - l0Size[a]!);
    const len = subs.length;
    for (let k = 0; k < len; k++) {
      // Distribuir simétricamente ±18u a lo largo del arco del brazo (el mayor cerca del centro del segmento)
      const centered = len > 1 ? (k / (len - 1) - 0.5) * 2.0 : 0;
      l0RadialOffset[subs[k]!] = centered * 16.0;
    }
  }

  return {
    numClusters: K,
    numArms,
    bulgeCluster,
    clusterArm,
    clusterRadius,
    l0RadialOffset,
    spiralTightness,
    spiralScaleR,
  };
}
