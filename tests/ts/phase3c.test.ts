import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_THEME_CONFIG,
  EDGE_FRAGMENT_SHADER,
  EDGE_VERTEX_SHADER,
  HUB_FRAGMENT_SHADER,
  HUB_VERTEX_SHADER,
  POINTS_FRAGMENT_SHADER,
  POINTS_VERTEX_SHADER,
  TONEMAP_FRAGMENT_SHADER,
  bloomSoftKneeWeight,
  composeBloomedHdr,
  computeMeanNodeCentroidDistance,
  dampCubicControlPoints,
  depthAttenuationT,
  depthBrightnessFactor,
  evalCubicBezier,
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
  tonemapPeak,
  type ColorPaletteMode,
  type GraphThemeConfig,
  type RgbTuple,
} from '../../packages/core-graph/src/index.ts';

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
});
