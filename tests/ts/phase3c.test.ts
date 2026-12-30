import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_SIM_SEED,
  DEFAULT_THEME_CONFIG,
  DEFAULT_TOPOLOGY_CONFIG,
  EDGE_FRAGMENT_SHADER,
  EDGE_VERTEX_SHADER,
  EdgeKindFlag,
  FlatOctreePool,
  HUB_FRAGMENT_SHADER,
  HUB_VERTEX_SHADER,
  NodeFlag,
  POINTS_FRAGMENT_SHADER,
  POINTS_VERTEX_SHADER,
  TONEMAP_FRAGMENT_SHADER,
  bloomSoftKneeWeight,
  buildCsrAndMasses,
  composeBloomedHdr,
  computeHierarchicalEdgeBundling,
  computeMeanNodeCentroidDistance,
  computeOrbitalZoneTargets,
  dampCubicControlPoints,
  depthAttenuationT,
  depthBrightnessFactor,
  evalCubicBezier,
  fillDeterministicSpherePositions,
  getColorPalette,
  holoRingOpacity,
  hubCentrality,
  hubWeight,
  isNonPastelRgb,
  phase3cUniformValues,
  resolveClusterRingRadius,
  resolveEffectivePaletteMode,
  resolveNoPastel,
  resolveThemePalette,
  stepLinLogPhysics,
  tonemapPeak,
  updateClusterCentroids,
  type ColorPaletteMode,
  type GraphThemeConfig,
  type LinLogSimulationState,
  type RgbTuple,
} from '../../packages/core-graph/src/index.ts';
import { getDefaultSandboxPrefs, loadSandboxPrefs, saveSandboxPrefs } from '../../apps/sandbox/src/prefs.ts';

function finite01(c: RgbTuple): boolean {
  return c.every((v) => Number.isFinite(v) && v >= 0 && v <= 1);
}

function zeroPhase3cTheme(): GraphThemeConfig {
  return {
    ...DEFAULT_THEME_CONFIG,
    hubHierarchy: 0,
    synapticPulse: 0,
    holoRings: 0,
    depthAttenuation: 0,
    bloom: 0,
  };
}

describe('Fase 3C · defaults y paridad con 3B', () => {
  it('expone defaults de Fase 3C con preset visual verificado y colorPalette cosmic', () => {
    assert.equal(DEFAULT_THEME_CONFIG.hubHierarchy, 0.60);
    assert.equal(DEFAULT_THEME_CONFIG.synapticPulse, 0.45);
    assert.equal(DEFAULT_THEME_CONFIG.holoRings, 0.50);
    assert.equal(DEFAULT_THEME_CONFIG.depthAttenuation, 0.45);
    assert.equal(DEFAULT_THEME_CONFIG.bloom, 0.40);
    assert.equal(DEFAULT_THEME_CONFIG.bloomThreshold, 0.85);
    assert.equal(DEFAULT_THEME_CONFIG.colorPalette, 'cosmic');
    assert.equal(DEFAULT_THEME_CONFIG.visualTheme, 'cosmic');
    assert.equal(DEFAULT_THEME_CONFIG.edgeCurvature, 1.40);
    assert.equal(DEFAULT_THEME_CONFIG.edgeBundling, 0.90);
    assert.equal(DEFAULT_THEME_CONFIG.leafOrbit, 0.00);
    assert.equal(DEFAULT_THEME_CONFIG.edgeThinning, 1.00);
    assert.equal(DEFAULT_THEME_CONFIG.restBrightness, 1.00);
    assert.equal(DEFAULT_THEME_CONFIG.colorSaturation, 1.80);
    assert.equal(DEFAULT_THEME_CONFIG.opacity, 1.00);
    assert.equal(DEFAULT_THEME_CONFIG.edgeWidth, 1.18);
    assert.equal(DEFAULT_THEME_CONFIG.fogDensity, 0.49);
  });

  it('con todos los controles 3C en 0 produce uniformes nulos (paridad 3B)', () => {
    const u = phase3cUniformValues(zeroPhase3cTheme(), { showSynapticPulses: true });
    assert.equal(u.uHubHierarchy, 0);
    assert.equal(u.uSynapticPulse, 0);
    assert.equal(u.uHoloRings, 0);
    assert.equal(u.uDepthAtten, 0);
    assert.equal(u.uBloom, 0);
    assert.equal(u.uBloomThreshold, 0.85);
  });
});

describe('Fase 3C · paletas Holo Neuronal y Sinapsis Bio', () => {
  it('expone 16 slots finitos en [0,1], 0..14 no pastel y es determinista', () => {
    for (const mode of ['holo-neuronal', 'sinapsis-bio'] as ColorPaletteMode[]) {
      const a = getColorPalette(mode);
      const b = getColorPalette(mode);
      assert.equal(a.length, 16);
      assert.deepEqual(a, b);
      for (let i = 0; i < 16; i++) {
        assert.equal(finite01(a[i]!), true, `${mode}[${i}]`);
      }
      for (let i = 0; i < 15; i++) {
        assert.equal(isNonPastelRgb(a[i]!), true, `${mode}[${i}]=${a[i]!.join(',')}`);
      }
      assert.equal(resolveNoPastel(mode), 1);
    }
    const holo = getColorPalette('holo-neuronal');
    assert.deepEqual(holo[0], [0.10, 0.85, 0.98]);
    assert.deepEqual(holo[1], [0.16, 0.36, 0.98]);
    assert.deepEqual(holo[2], [0.58, 0.30, 0.98]);
  });
});

describe('Fase 3C · precedencia de paleta', () => {
  it('colorPalette explícito gana sobre visualTheme y conserva defaults', () => {
    assert.equal(
      resolveEffectivePaletteMode({ colorPalette: 'oklch', visualTheme: 'cosmic' }),
      'oklch',
    );
    const fallback = new Float32Array(16 * 3);
    fallback.fill(0.42);
    const oklch = resolveThemePalette(
      { ...DEFAULT_THEME_CONFIG, colorPalette: 'oklch', visualTheme: 'cosmic' },
      fallback,
    );
    assert.equal(oklch[0], fallback[0]);
    assert.equal(oklch[1], fallback[1]);
    assert.equal(oklch[2], fallback[2]);

    assert.equal(
      resolveEffectivePaletteMode({ colorPalette: 'holo-neuronal', visualTheme: 'cosmic' }),
      'holo-neuronal',
    );
    const holoRgb = resolveThemePalette(
      { ...DEFAULT_THEME_CONFIG, colorPalette: 'holo-neuronal', visualTheme: 'metallic' },
      fallback,
    );
    const holo = getColorPalette('holo-neuronal');
    assert.ok(Math.abs(holoRgb[0]! - holo[0]![0]) < 1e-6);
    assert.ok(Math.abs(holoRgb[1]! - holo[0]![1]) < 1e-6);
    assert.ok(Math.abs(holoRgb[2]! - holo[0]![2]) < 1e-6);

    assert.equal(resolveEffectivePaletteMode({ visualTheme: 'metallic' }), 'metallic');
    assert.equal(resolveEffectivePaletteMode({ visualTheme: 'obsidian' }), 'oklch');
    assert.equal(resolveEffectivePaletteMode({ visualTheme: 'cosmic' }), 'cosmic');
    assert.equal(DEFAULT_THEME_CONFIG.colorPalette, 'cosmic');
    assert.equal(resolveNoPastel('cosmic'), 1);
    assert.equal(resolveNoPastel('oklch'), 0);
  });
});

describe('Fase 3C · anillos holográficos Macro', () => {
  it('opacidad 0 en camDist <= 190, monótona y acotada por 0.22 * holoRings', () => {
    const rings = 0.50;
    assert.equal(holoRingOpacity(80, rings, 1), 0);
    assert.equal(holoRingOpacity(190, rings, 1), 0);
    let prev = 0;
    for (let d = 191; d <= 420; d += 7) {
      const o = holoRingOpacity(d, rings, 1);
      assert.ok(o + 1e-9 >= prev, `no monótona en ${d}: ${prev} -> ${o}`);
      assert.ok(o <= 0.22 * rings + 1e-9, `opacidad ${o} supera tope`);
      prev = o;
    }
    assert.ok(holoRingOpacity(300, rings, 1) > 0);
    assert.equal(holoRingOpacity(320, rings, 0), 0);
    assert.equal(holoRingOpacity(320, 0, 1), 0);
    assert.ok(Math.abs(resolveClusterRingRadius(0, 20) - 1.25 * 20) < 1e-9);
    assert.equal(resolveClusterRingRadius(18, 20), 18);

    const positions = new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]);
    const clusterIds = new Uint32Array([0, 0, 1]);
    const centroids = new Float32Array(16 * 3);
    centroids[0] = 5;
    const mean = computeMeanNodeCentroidDistance(3, positions, clusterIds, centroids, 2);
    assert.ok(mean[0]! > 0);
    assert.ok(Number.isFinite(mean[0]!));
  });
});

describe('Fase 3C · atenuación Z atmosférica', () => {
  it('vale 1 en el plano focal, decrece con la distancia y no baja de 0.6 al default', () => {
    const dRef = 260;
    const atten = DEFAULT_THEME_CONFIG.depthAttenuation ?? 0.45;
    assert.equal(depthAttenuationT(dRef, dRef, atten), 0);
    assert.equal(depthBrightnessFactor(dRef, dRef, atten), 1);
    let prev = 1;
    for (let d = dRef; d <= dRef + 800; d += 40) {
      const f = depthBrightnessFactor(d, dRef, atten);
      assert.ok(f <= prev + 1e-12, `brillo no decrece en ${d}`);
      assert.ok(f >= 0.6 - 1e-9, `brillo ${f} < 0.6`);
      prev = f;
    }
    assert.ok(depthBrightnessFactor(dRef + 400, dRef, atten) < 1);
    assert.equal(depthBrightnessFactor(dRef + 400, dRef, 0), 1);
  });
});

describe('Fase 3C · bloom selectivo', () => {
  it('peso 0 bajo T, monótono y acotado; pico post-tonemap <= 0.985', () => {
    const T = 0.85;
    assert.equal(bloomSoftKneeWeight(0.2, T), 0);
    assert.equal(bloomSoftKneeWeight(T, T), 0);
    let prev = 0;
    for (let l = T; l <= 2.0; l += 0.05) {
      const w = bloomSoftKneeWeight(l, T);
      assert.ok(w + 1e-12 >= prev, `knee no monótono en ${l}`);
      assert.ok(w >= 0 && w <= 1);
      prev = w;
    }
    assert.ok(bloomSoftKneeWeight(T + 0.25, T) >= 0.999);
    const hdr = composeBloomedHdr(1.4, 0.8, 0.40);
    assert.ok(hdr > 1.4);
    const peak = tonemapPeak(hdr, 1.38, 1.05);
    assert.ok(peak <= 0.985 + 1e-9, `peak=${peak}`);
    const hot = tonemapPeak(composeBloomedHdr(8, 4, 1), 1.38, 1.05);
    assert.ok(hot <= 0.985 + 1e-9, `hot=${hot}`);
    assert.equal(composeBloomedHdr(1.4, 0.8, 0), 1.4);
  });
});

describe('Fase 3C · centralidad de hubs', () => {
  it('hubW es monótono en radio y los hubs quedan >= 0.85', () => {
    let prev = -1;
    for (let r = 0.40; r <= 1.80; r += 0.05) {
      const c = hubCentrality(r);
      assert.ok(c + 1e-12 >= prev, `centralidad no monótona en ${r}`);
      assert.ok(c >= 0 && c <= 1);
      prev = c;
    }
    assert.equal(hubCentrality(0.52), 0);
    assert.equal(hubCentrality(1.62), 1);
    assert.ok(hubWeight(0.52, true, false) >= 0.85);
    assert.ok(hubWeight(0.70, true, false) >= 0.85);
    assert.ok(hubWeight(0.52, false, true) >= 0.55);
    assert.ok(hubWeight(1.40, false, false) > hubWeight(0.70, false, false));
  });
});

describe('Fase 3C · fuentes GLSL', () => {
  it('los shaders declaran uSynapticPulse, uHubHierarchy, uDepthAtten y uBloom', () => {
    const blob = [
      EDGE_FRAGMENT_SHADER,
      POINTS_VERTEX_SHADER,
      POINTS_FRAGMENT_SHADER,
      HUB_VERTEX_SHADER,
      HUB_FRAGMENT_SHADER,
      TONEMAP_FRAGMENT_SHADER,
    ].join('\n');
    assert.equal(blob.includes('uSynapticPulse'), true);
    assert.equal(blob.includes('uHubHierarchy'), true);
    assert.equal(blob.includes('uDepthAtten'), true);
    assert.equal(blob.includes('uBloom'), true);
    assert.equal(EDGE_VERTEX_SHADER.includes('dampCubicControl'), true);
  });
});

describe('Fase 3C · arcos cúbicos suaves anti-kinks', () => {
  it('amortigua sobreimpulso extremo de puntos de control sin producir quiebres ni retrocesos', () => {
    const c1 = new Float32Array([-180, 260, 0]);
    const c2 = new Float32Array([280, 260, 0]);
    dampCubicControlPoints(0, 0, 0, 100, 0, 0, c1, c2);

    // Control points quedan acotados suavemente respecto a la cuerda (L=100)
    assert.ok(c1[0]! > -10 && c1[0]! < 90, `c1.x=${c1[0]}`);
    assert.ok(c2[0]! > 10 && c2[0]! < 110, `c2.x=${c2[0]}`);
    assert.ok(c1[1]! < 90 && c2[1]! < 90, `c1.y=${c1[1]} c2.y=${c2[1]}`);

    // Evaluar la curva en 24 segmentos: ningún ángulo consecutivo debe formar quiebre agudo (>35°)
    const pts: Array<[number, number, number]> = [];
    const tmp = new Float32Array(3);
    for (let i = 0; i <= 24; i++) {
      evalCubicBezier(0, 0, 0, c1[0]!, c1[1]!, c1[2]!, c2[0]!, c2[1]!, c2[2]!, 100, 0, 0, i / 24, tmp);
      pts.push([tmp[0]!, tmp[1]!, tmp[2]!]);
    }
    let maxTurnDeg = 0;
    for (let i = 1; i < pts.length - 1; i++) {
      const a = pts[i - 1]!;
      const b = pts[i]!;
      const c = pts[i + 1]!;
      const v1x = b[0] - a[0]; const v1y = b[1] - a[1]; const v1z = b[2] - a[2];
      const v2x = c[0] - b[0]; const v2y = c[1] - b[1]; const v2z = c[2] - b[2];
      const l1 = Math.hypot(v1x, v1y, v1z);
      const l2 = Math.hypot(v2x, v2y, v2z);
      const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y + v1z * v2z) / (l1 * l2)));
      const deg = (Math.acos(cos) * 180) / Math.PI;
      if (deg > maxTurnDeg) maxTurnDeg = deg;
    }
    assert.ok(maxTurnDeg < 25, `ángulo máximo entre segmentos demasiado agudo: ${maxTurnDeg.toFixed(1)}°`);
  });

  it('soporta edgeCurvature hasta 2.60 en shader y edgeBundling en (1.0..1.60] más cohesivo sin NaN', () => {
    assert.equal(EDGE_VERTEX_SHADER.includes('clamp(uCurvature, 0.0, 2.6)'), true);

    const N = 8;
    const pos = new Float32Array([
      -45, -8, 0,  -42, 6, 2,  -38, -2, -4,  -40, 10, 3,
       45, -6, 0,   42, 8, -2,  38,  4,  4,   40, -10, -3,
    ]);
    const flags = new Uint8Array(N);
    const l1 = new Uint32Array([0, 0, 0, 0, 1, 1, 1, 1]);
    const l0 = new Uint32Array([0, 0, 0, 0, 1, 1, 1, 1]);
    const src = new Uint32Array([0, 1, 2, 3]);
    const dst = new Uint32Array([4, 5, 6, 7]);
    const w = new Float32Array([0.45, 0.42, 0.38, 0.40]);
    const kf = new Uint8Array([EdgeKindFlag.EXPLICIT_LINK, EdgeKindFlag.EXPLICIT_LINK, EdgeKindFlag.EXPLICIT_LINK, EdgeKindFlag.EXPLICIT_LINK]);
    const cL1 = new Float32Array(16 * 3);
    const cL0 = new Float32Array(2 * 3);
    const { vaultCenter } = updateClusterCentroids(N, pos, flags, l1, l0, 2, 2, cL1, cL0);

    const cp09_1 = new Float32Array(4 * 3);
    const cp09_2 = new Float32Array(4 * 3);
    computeHierarchicalEdgeBundling(4, src, dst, w, kf, pos, l1, l0, cL1, cL0, vaultCenter, cp09_1, {
      edgeBundling: 0.9,
      outControlPoints2: cp09_2,
    });

    const cp16_1 = new Float32Array(4 * 3);
    const cp16_2 = new Float32Array(4 * 3);
    computeHierarchicalEdgeBundling(4, src, dst, w, kf, pos, l1, l0, cL1, cL0, vaultCenter, cp16_1, {
      edgeBundling: 1.6,
      outControlPoints2: cp16_2,
    });

    for (let i = 0; i < cp16_1.length; i++) {
      assert.equal(Number.isFinite(cp16_1[i]!), true);
      assert.equal(Number.isFinite(cp16_2[i]!), true);
    }

    const avgMidSpread = (c1: Float32Array, c2: Float32Array): number => {
      const mids: Array<[number, number, number]> = [];
      const tmp = new Float32Array(3);
      for (let e = 0; e < 4; e++) {
        const u = src[e]!;
        const v = dst[e]!;
        evalCubicBezier(
          pos[u * 3]!, pos[u * 3 + 1]!, pos[u * 3 + 2]!,
          c1[e * 3]!, c1[e * 3 + 1]!, c1[e * 3 + 2]!,
          c2[e * 3]!, c2[e * 3 + 1]!, c2[e * 3 + 2]!,
          pos[v * 3]!, pos[v * 3 + 1]!, pos[v * 3 + 2]!,
          0.5,
          tmp,
        );
        mids.push([tmp[0]!, tmp[1]!, tmp[2]!]);
      }
      let sum = 0;
      let cnt = 0;
      for (let i = 0; i < mids.length; i++) {
        for (let j = i + 1; j < mids.length; j++) {
          sum += Math.hypot(
            mids[i]![0] - mids[j]![0],
            mids[i]![1] - mids[j]![1],
            mids[i]![2] - mids[j]![2],
          );
          cnt++;
        }
      }
      return sum / cnt;
    };

    const spread09 = avgMidSpread(cp09_1, cp09_2);
    const spread16 = avgMidSpread(cp16_1, cp16_2);
    assert.ok(spread16 < spread09, `bundling 1.60 (${spread16.toFixed(3)}) debe ser más cohesivo que 0.90 (${spread09.toFixed(3)})`);

    // Verificar que prefs acepta y preserva el rango ampliado (2.60 / 1.60 / 0.120)
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
    };
    const expanded = { ...getDefaultSandboxPrefs(), edgeCurvature: 2.6, edgeBundling: 1.6, ktax: 0.12 };
    saveSandboxPrefs(expanded, storage);
    const loaded = loadSandboxPrefs(storage);
    assert.equal(loaded.edgeCurvature, 2.6);
    assert.equal(loaded.edgeBundling, 1.6);
    assert.equal(loaded.ktax, 0.12);
  });
});

describe('Fase 3C · determinismo cold == warm y zonificación orbital k_tax', () => {
  it('arranque en frío y Re-simular caos desde semilla 202610 producen posiciones 100% idénticas', () => {
    assert.equal(DEFAULT_SIM_SEED, 202610);
    const N = 12;
    const src = new Uint32Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0, 4, 8]);
    const dst = new Uint32Array([1, 2, 3, 0, 5, 6, 7, 4, 9, 10, 4, 8, 11]);
    const w = new Float32Array(src.length).fill(0.65);
    const kf = new Uint8Array(src.length).fill(EdgeKindFlag.EXPLICIT_LINK);
    const flags = new Uint8Array(N);
    flags[0] = NodeFlag.HUB;
    flags[4] = NodeFlag.HUB;
    flags[8] = NodeFlag.HUB;
    const info = new Float32Array(N).fill(0.4);
    const l1 = new Uint32Array([0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2]);
    const l0 = new Uint32Array(l1);
    const csr = buildCsrAndMasses(N, src, dst, w, kf, flags, info);

    const makeState = (): LinLogSimulationState => {
      const positions = new Float32Array(N * 3);
      fillDeterministicSpherePositions(positions, flags, N, DEFAULT_SIM_SEED);
      const centroidsL1 = new Float32Array(16 * 3);
      const centroidsL0 = new Float32Array(3 * 3);
      const { vaultCenter } = updateClusterCentroids(N, positions, flags, l1, l0, 3, 3, centroidsL1, centroidsL0);
      return {
        nodeCount: N,
        realCount: N,
        edgeCount: src.length,
        countL1: 3,
        countL0: 3,
        positions,
        anchorPositions: new Float32Array(positions),
        forces: new Float32Array(N * 3),
        prevForces: new Float32Array(N * 3),
        masses: csr.masses,
        temperatures: new Float32Array(N).fill(1.0),
        nodeFlags: flags,
        edgeSources: src,
        edgeTargets: dst,
        edgeWeights: w,
        edgeKindFlags: kf,
        clusterL1: l1,
        clusterL0: l0,
        centroidsL1,
        centroidsL0,
        vaultCenter,
        fullCsr: csr.full,
        octree: new FlatOctreePool(256),
        config: { ...DEFAULT_TOPOLOGY_CONFIG },
        globalSpeed: 0.8,
        tick: 0,
        maxTicks: 40,
        calmTicks: 0,
        isIncremental: false,
        state: 'running',
      };
    };

    // Corrida en frío
    const sim = makeState();
    for (let t = 0; t < 25; t++) stepLinLogPhysics(sim);
    const coldSnapshot = new Float32Array(sim.positions);

    // Simular "Re-simular caos" exacto sobre el mismo estado ya asentado/movido
    fillDeterministicSpherePositions(sim.positions, sim.nodeFlags, sim.nodeCount, DEFAULT_SIM_SEED);
    sim.temperatures.fill(1.0);
    sim.anchorPositions.set(sim.positions);
    sim.forces.fill(0);
    sim.prevForces.fill(0);
    const { vaultCenter } = updateClusterCentroids(
      sim.nodeCount,
      sim.positions,
      sim.nodeFlags,
      sim.clusterL1,
      sim.clusterL0,
      sim.countL1,
      sim.countL0,
      sim.centroidsL1,
      sim.centroidsL0,
    );
    sim.vaultCenter = vaultCenter;
    sim.globalSpeed = 0.8;
    sim.tick = 0;
    sim.calmTicks = 0;
    sim.state = 'running';

    for (let t = 0; t < 25; t++) stepLinLogPhysics(sim);

    for (let i = 0; i < coldSnapshot.length; i++) {
      assert.equal(sim.positions[i], coldSnapshot[i], `pos[${i}] difiere entre cold y warm`);
    }
  });

  it('k_tax hasta 0.120 separa comunidades en sectores orbitales 3D sin colapsarlas ni generar NaN', () => {
    const centroids = new Float32Array(16 * 3);
    // 4 comunidades inicialmente muy próximas en un mismo cuadrante
    centroids.set([18, 4, 2], 0);
    centroids.set([20, 6, 3], 3);
    centroids.set([19, 2, 5], 6);
    centroids.set([17, 5, 1], 9);

    const lowX = new Float32Array(16);
    const lowY = new Float32Array(16);
    const lowZ = new Float32Array(16);
    computeOrbitalZoneTargets(4, centroids, [0, 0, 0], 0.03, lowX, lowY, lowZ);

    const hiX = new Float32Array(16);
    const hiY = new Float32Array(16);
    const hiZ = new Float32Array(16);
    computeOrbitalZoneTargets(4, centroids, [0, 0, 0], 0.12, hiX, hiY, hiZ);

    const meanPairDist = (x: Float32Array, y: Float32Array, z: Float32Array): number => {
      let s = 0;
      let c = 0;
      for (let a = 0; a < 4; a++) {
        assert.equal(Number.isFinite(x[a]!) && Number.isFinite(y[a]!) && Number.isFinite(z[a]!), true);
        for (let b = a + 1; b < 4; b++) {
          s += Math.hypot(x[a]! - x[b]!, y[a]! - y[b]!, z[a]! - z[b]!);
          c++;
        }
      }
      return s / c;
    };

    const dLow = meanPairDist(lowX, lowY, lowZ);
    const dHi = meanPairDist(hiX, hiY, hiZ);
    assert.ok(dHi > dLow * 1.4, `zonas orbitales a k_tax=0.12 (${dHi.toFixed(2)}) deben separarse más que a 0.03 (${dLow.toFixed(2)})`);
  });
});
