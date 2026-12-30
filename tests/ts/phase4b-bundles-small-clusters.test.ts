import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BLOOM_KARIS_FRAGMENT_SHADER,
  BLOOM_KAWASE_DOWN_FRAGMENT_SHADER,
  BLOOM_KAWASE_UP_FRAGMENT_SHADER,
  DEFAULT_TOPOLOGY_CONFIG,
  EDGE_BEZIER_SEGMENTS_LONG,
  EDGE_FRAGMENT_SHADER,
  EDGE_VERTEX_SHADER,
  POINTS_FRAGMENT_SHADER,
  bundleDensityFactor,
  classifySmallCommunityWeight,
  computeBundleDensityFactors,
  computeParticipationAndEntropy,
  geometricLodSegments,
  reparameterizeCubicArcLength,
  buildCsrAndMasses,
  EdgeKindFlag,
} from '../../packages/core-graph/src/index.ts';
import { getDefaultSandboxPrefs, loadSandboxPrefs, SANDBOX_PREFS_KEY } from '../../apps/sandbox/src/prefs.ts';

describe('Fase 4B · clasificación y defaults de grupos pequeños', () => {
  it('clasifica de forma suave comunidades bajo 45% de la media o 6% del total', () => {
    assert.equal(DEFAULT_TOPOLOGY_CONFIG.smallClusterRadialScale, 0.58);
    assert.equal(DEFAULT_TOPOLOGY_CONFIG.smallClusterCohesion, 1.55);
    const small = classifySmallCommunityWeight(22, 80, 400);
    const mid = classifySmallCommunityWeight(40, 80, 400);
    const large = classifySmallCommunityWeight(120, 80, 400);
    assert.ok(small > 0.75, `pequeño=${small}`);
    assert.ok(large < 0.15, `grande=${large}`);
    assert.ok(mid < small && mid > large);
  });

  it('persiste smallClusterRadialScale y smallClusterCohesion en prefs v1', () => {
    const store = new Map<string, string>();
    const mockStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
    };
    const defaults = getDefaultSandboxPrefs();
    assert.equal(defaults.smallClusterRadialScale, 0.58);
    assert.equal(defaults.smallClusterCohesion, 1.55);
    store.set(SANDBOX_PREFS_KEY, JSON.stringify({
      ...defaults,
      smallClusterRadialScale: 0.41,
      smallClusterCohesion: 2.05,
    }));
    const loaded = loadSandboxPrefs(mockStorage);
    assert.equal(loaded.smallClusterRadialScale, 0.41);
    assert.equal(loaded.smallClusterCohesion, 2.05);
  });
});

describe('Fase 4B · densidad de haz n^-0.6', () => {
  it('amortigua de forma monótona al crecer la cardinalidad', () => {
    const f1 = bundleDensityFactor(1);
    const f8 = bundleDensityFactor(8);
    const f64 = bundleDensityFactor(64);
    const f200 = bundleDensityFactor(200);
    assert.ok(Math.abs(f1 - 1) < 1e-9);
    assert.ok(f8 < f1);
    assert.ok(f64 < f8);
    assert.ok(f200 < f64);
    assert.ok(Math.abs(f200 - Math.pow(200, -0.6)) < 1e-9);
  });

  it('asigna menor emisividad al par de comunidades más denso', () => {
    const n = 12;
    const clusterL1 = new Uint32Array([0, 0, 0, 0, 0, 0, 1, 1, 1, 2, 2, 2]);
    const clusterL0 = clusterL1;
    const src = new Uint32Array([0, 1, 2, 3, 4, 0, 6, 9]);
    const dst = new Uint32Array([6, 6, 7, 7, 8, 7, 9, 10]);
    const degrees = new Uint32Array(n).fill(2);
    const dens = new Float32Array(src.length);
    const fiber = new Float32Array(src.length);
    computeBundleDensityFactors(src.length, src, dst, clusterL1, clusterL0, degrees, dens, fiber);
    // aristas 0-5 son L1 0↔1 (6 fibras); 6 es 1↔2 (1 fibra)
    assert.ok(dens[0]! < dens[6]!, `denso ${dens[0]} debe ser < ralo ${dens[6]}`);
    assert.equal(fiber[0], 1);
    assert.equal(fiber[6], 1);
  });
});

describe('Fase 4B · participationPi Guimerà–Amaral', () => {
  it('vale 0 intra-cluster, 0.5 en split 2-vías y ~0.667 en 3-vías', () => {
    const flags = new Uint8Array(7);
    const info = new Float32Array(7).fill(0.35);

    const intraSrc = new Uint32Array([0, 0, 0]);
    const intraDst = new Uint32Array([1, 2, 3]);
    const intraW = new Float32Array([1, 1, 1]);
    const intraK = new Uint8Array(3).fill(EdgeKindFlag.EXPLICIT_LINK);
    const intraC = new Uint32Array([0, 0, 0, 0, 0, 0, 0]);
    const intraCsr = buildCsrAndMasses(7, intraSrc, intraDst, intraW, intraK, flags, info);
    const pi0 = new Float32Array(7);
    const en0 = new Float32Array(7);
    computeParticipationAndEntropy(7, intraCsr.full, intraC, flags, pi0, en0);
    assert.ok(Math.abs(pi0[0]!) < 1e-9, `intra Pi=${pi0[0]}`);

    const biSrc = new Uint32Array([0, 0]);
    const biDst = new Uint32Array([1, 2]);
    const biW = new Float32Array([1, 1]);
    const biK = new Uint8Array(2).fill(EdgeKindFlag.EXPLICIT_LINK);
    const biC = new Uint32Array([0, 1, 2, 0, 0, 0, 0]);
    const biCsr = buildCsrAndMasses(7, biSrc, biDst, biW, biK, flags, info);
    const pi1 = new Float32Array(7);
    const en1 = new Float32Array(7);
    computeParticipationAndEntropy(7, biCsr.full, biC, flags, pi1, en1);
    assert.ok(Math.abs(pi1[0]! - 0.5) < 1e-6, `split 2 Pi=${pi1[0]}`);

    const triSrc = new Uint32Array([0, 0, 0]);
    const triDst = new Uint32Array([1, 2, 3]);
    const triW = new Float32Array([1, 1, 1]);
    const triK = new Uint8Array(3).fill(EdgeKindFlag.EXPLICIT_LINK);
    const triC = new Uint32Array([0, 1, 2, 3, 0, 0, 0]);
    const triCsr = buildCsrAndMasses(7, triSrc, triDst, triW, triK, flags, info);
    const pi2 = new Float32Array(7);
    const en2 = new Float32Array(7);
    computeParticipationAndEntropy(7, triCsr.full, triC, flags, pi2, en2);
    assert.ok(Math.abs(pi2[0]! - 2 / 3) < 1e-6, `split 3 Pi=${pi2[0]}`);
    assert.ok(en2[0]! > en1[0]!);
  });
});

describe('Fase 4B · shaders, bloom Karis y LOD geométrico', () => {
  it('expone Karis-13, Dual-Kawase, iridiscencia, fibras U y 32 segmentos', () => {
    assert.equal(EDGE_BEZIER_SEGMENTS_LONG, 32);
    assert.equal(BLOOM_KARIS_FRAGMENT_SHADER.includes('karis'), true);
    assert.equal(BLOOM_KAWASE_DOWN_FRAGMENT_SHADER.includes('0.125'), true);
    assert.equal(BLOOM_KAWASE_UP_FRAGMENT_SHADER.includes('uPrevTex'), true);
    assert.equal(EDGE_VERTEX_SHADER.includes('aFiber'), true);
    assert.equal(EDGE_VERTEX_SHADER.includes('remapArcLength4'), true);
    assert.equal(EDGE_VERTEX_SHADER.includes('bundleN'), true);
    assert.equal(EDGE_FRAGMENT_SHADER.includes('fwidth(vSide)'), true);
    assert.equal(POINTS_FRAGMENT_SHADER.includes('filmAmt'), true);
    assert.equal(geometricLodSegments(20, 1.4, 0.9, true), 16);
    assert.equal(geometricLodSegments(20, 1.4, 0.9, false), 24);
    assert.equal(geometricLodSegments(90, 1.4, 0.9, false), 32);
    const t = reparameterizeCubicArcLength(0, 0, 0, 0, 8, 0, 10, 8, 0, 10, 0, 0, 0.5);
    assert.ok(t > 0.2 && t < 0.8);
  });
});
