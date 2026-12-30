import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  AMBIENT_DUST_COUNT,
  AMBIENT_DUST_MAX,
  AMBIENT_DUST_VERTEX_SHADER,
  AMBIENT_NEBULA_MAX,
  AMBIENT_NEBULA_VERTEX_SHADER,
  DEFAULT_THEME_CONFIG,
  EDGE_FRAGMENT_SHADER,
  EDGE_VERTEX_SHADER,
  HUB_FRAGMENT_SHADER,
  HUB_HOP_CAP,
  InternalOrbitController,
  LABEL_ORBIT_SLOTS,
  NodeFlag,
  POINTS_FRAGMENT_SHADER,
  SpatialHashGrid,
  TONEMAP_FRAGMENT_SHADER,
  allocateSimulationBuffers,
  apcaContrast,
  buildAmbientDust,
  buildAmbientNebulae,
  computeHubHopDistances,
  fillEdgeHopAttribs,
  packEdgeHopAttrib,
  pickLabelInk,
  pickOrbitalSlot,
  relativeLuminanceSrgb,
  type FieldCluster,
  type GraphDataset,
} from '../../packages/core-graph/src/index.ts';
import { getDefaultSandboxPrefs, loadSandboxPrefs, SANDBOX_PREFS_KEY } from '../../apps/sandbox/src/prefs.ts';

function mockCanvas(): HTMLElement {
  const el = {
    style: { cursor: 'grab' },
    hasAttribute: () => true,
    setAttribute: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 800, right: 1280, bottom: 800, x: 0, y: 0, toJSON: () => ({}) }),
    setPointerCapture: () => undefined,
  };
  return el as unknown as HTMLElement;
}

describe('Fase 4C · cámara en conjunto', () => {
  it('rueda y pinch no desplazan el pivote de órbita', () => {
    const canvas = mockCanvas();
    const orbit = new InternalOrbitController({ element: canvas, keyboardScope: canvas, initialRadius: 260 });
    orbit.snapTo(4, -2, 1, 260);
    const t0 = new Float32Array(3);
    orbit.copyDesiredTarget(t0);
    orbit.applyZoom(Math.exp(120 * 0.00125));
    orbit.applyZoom(0.91);
    const t1 = new Float32Array(3);
    orbit.copyDesiredTarget(t1);
    assert.ok(Math.hypot(t1[0]! - t0[0]!, t1[1]! - t0[1]!, t1[2]! - t0[2]!) < 1e-9);
    orbit.dispose();
  });
});

describe('Fase 4C · tipografía APCA y colocación orbital', () => {
  it('APCA da más contraste a texto claro sobre vacío que sobre un hub brillante', () => {
    const darkY = relativeLuminanceSrgb(0.02, 0.03, 0.05);
    const brightY = relativeLuminanceSrgb(0.92, 0.88, 0.7);
    const textY = relativeLuminanceSrgb(0.89, 0.91, 0.94);
    const lcDark = apcaContrast(textY, darkY);
    const lcBright = apcaContrast(textY, brightY);
    assert.ok(Math.abs(lcDark) > Math.abs(lcBright), `Lc vacío=${lcDark} hub=${lcBright}`);
    const inkDark = pickLabelInk([0.02, 0.03, 0.05], false);
    const inkBright = pickLabelInk([0.95, 0.9, 0.72], false);
    assert.ok(inkDark.text.startsWith('#'));
    assert.ok(inkBright.scrim.includes('rgba'));
    assert.ok(Math.abs(inkDark.lc) > 40);
  });

  it('8 candidatos + Spatial Hash Grid colocan etiquetas sin solapes y con histéresis de ranura', () => {
    assert.equal(LABEL_ORBIT_SLOTS.length, 8);
    const grid = new SpatialHashGrid(28);
    const placed: Array<{ x: number; y: number; w: number; h: number }> = [];
    const nodes = [
      { sx: 200, sy: 180, w: 64, h: 16 },
      { sx: 214, sy: 188, w: 70, h: 16 },
      { sx: 360, sy: 240, w: 52, h: 16 },
      { sx: 368, sy: 246, w: 58, h: 16 },
    ];
    const slots: number[] = [];
    for (const n of nodes) {
      const pick = pickOrbitalSlot(n.sx, n.sy, n.w, n.h, grid, -1);
      assert.ok(pick, 'debe encontrar una ranura libre');
      grid.insert({ x: pick!.x, y: pick!.y, w: n.w, h: n.h });
      placed.push({ x: pick!.x, y: pick!.y, w: n.w, h: n.h });
      slots.push(pick!.slot);
    }
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        const a = placed[i]!;
        const b = placed[j]!;
        const overlap = Math.abs(a.x - b.x) < (a.w + b.w) * 0.52 && Math.abs(a.y - b.y) < (a.h + b.h) * 0.65;
        assert.equal(overlap, false, `solape entre ${i} y ${j}`);
      }
    }
    const prefer = pickOrbitalSlot(nodes[0]!.sx, nodes[0]!.sy, nodes[0]!.w, nodes[0]!.h, new SpatialHashGrid(28), slots[0]!);
    assert.equal(prefer?.slot, slots[0], 'la histéresis conserva la ranura previa si sigue libre');
  });
});

describe('Fase 4C · hops BFS desde hubs', () => {
  it('asigna hop 0 a hubs, hop 1 a vecinos y es determinista', () => {
    const N = 5;
    const flags = new Uint8Array(N);
    flags[0] = NodeFlag.HUB;
    const degrees = new Uint32Array([2, 2, 2, 1, 1]);
    // 0-1-2-3 , 0-4
    const offsets = new Uint32Array([0, 2, 4, 6, 7, 8]);
    const neighbors = new Uint32Array([1, 4, 0, 2, 1, 3, 2, 0]);
    const csr = {
      offsets,
      neighbors,
      edgeIndices: new Uint32Array(8),
      directions: new Uint8Array(8),
      weights: new Float32Array(8),
    };
    const hopA = new Uint8Array(N);
    const hopB = new Uint8Array(N);
    computeHubHopDistances(N, csr, flags, degrees, hopA);
    computeHubHopDistances(N, csr, flags, degrees, hopB);
    assert.equal(hopA[0], 0);
    assert.equal(hopA[1], 1);
    assert.equal(hopA[4], 1);
    assert.equal(hopA[2], 2);
    assert.equal(hopA[3], 3);
    assert.deepEqual(Array.from(hopA), Array.from(hopB));
    assert.ok(hopA[3]! <= HUB_HOP_CAP);

    const packed = packEdgeHopAttrib(hopA[0]!, hopA[1]!);
    assert.ok(Math.abs(packed - 0.1) < 1e-6);
    const src = new Uint32Array([0, 1, 2]);
    const dst = new Uint32Array([1, 2, 3]);
    const out = new Float32Array(3);
    fillEdgeHopAttribs(3, src, dst, hopA, out);
    assert.ok(Math.abs(out[0]! - packEdgeHopAttrib(0, 1)) < 1e-6);
    assert.equal(EDGE_VERTEX_SHADER.includes('vHop'), true);
    assert.equal(EDGE_FRAGMENT_SHADER.includes('vHop * 0.14'), true);
  });
});

describe('Fase 4C · vacío vivo y acabado óptico', () => {
  it('genera polvo y nebulosas deterministas y acotadas', () => {
    const a = buildAmbientDust(AMBIENT_DUST_COUNT, 260, 202610);
    const b = buildAmbientDust(AMBIENT_DUST_COUNT, 260, 202610);
    assert.equal(a.count, AMBIENT_DUST_COUNT);
    assert.ok(a.count <= AMBIENT_DUST_MAX);
    assert.deepEqual(Array.from(a.positions), Array.from(b.positions));
    assert.deepEqual(Array.from(a.phases), Array.from(b.phases));

    const buffers = allocateSimulationBuffers(6, 0, 3);
    for (let i = 0; i < 6; i++) {
      buffers.nodeClusterL0[i] = i < 3 ? 0 : 1;
      buffers.nodePositions[i * 3] = i * 4;
      buffers.nodePositions[i * 3 + 1] = i;
      buffers.nodePositions[i * 3 + 2] = -i;
      buffers.clusterColorsRgb[0] = 0.8;
      buffers.clusterColorsRgb[1] = 0.2;
      buffers.clusterColorsRgb[2] = 0.3;
    }
    const cluster = (k: number): FieldCluster => ({
      index: k,
      id: `c${k}`,
      label: `C${k}`,
      sourceType: 'leiden',
      colorHex: '#88aaff',
      colorRgb: [0.5, 0.6, 1],
      centroid: [0, 0, 0],
      attractorStrength: 1,
      radius: 12,
      memberCount: 3,
      enabled: true,
    });
    const dataset: GraphDataset = {
      schemaVersion: 1,
      datasetId: 'synth',
      nodes: [],
      edges: [],
      clusters: [cluster(0), cluster(1), cluster(2)],
      buffers,
      generatedAt: 0,
    };
    const nebulae = Array.from({ length: AMBIENT_NEBULA_MAX }, () => ({
      x: 0, y: 0, z: 0, r: 0, g: 0, b: 0, radius: 1, intensity: 1,
    }));
    const n = buildAmbientNebulae(dataset, nebulae);
    assert.ok(n <= AMBIENT_NEBULA_MAX);
    assert.ok(n >= 1);
    const n2 = buildAmbientNebulae(dataset, nebulae);
    assert.equal(n2, n);
  });

  it('el tonemap incluye viñeta ~8% y grano, y los shaders atenúan foc < 0.5', () => {
    assert.equal(TONEMAP_FRAGMENT_SHADER.includes('0.08'), true);
    assert.equal(TONEMAP_FRAGMENT_SHADER.includes('vignette'), true);
    assert.equal(TONEMAP_FRAGMENT_SHADER.includes('0.5 / 255.0'), true);
    assert.equal(POINTS_FRAGMENT_SHADER.includes('vFocus < 0.5'), true);
    assert.equal(HUB_FRAGMENT_SHADER.includes('vFocus < 0.5'), true);
    assert.equal(EDGE_FRAGMENT_SHADER.includes('vFoc < 0.5'), true);
    assert.equal(DEFAULT_THEME_CONFIG.ambientVoid, 0.38);
  });

  it('el fade de nebulosa crece con uCamDist y no invierte smoothstep', () => {
    assert.equal(AMBIENT_NEBULA_VERTEX_SHADER.includes('1.0 - smoothstep'), false);
    assert.equal(
      AMBIENT_NEBULA_VERTEX_SHADER.includes('smoothstep(uLayoutRadius * 0.28, uLayoutRadius * 1.05, uCamDist)'),
      true,
    );
    assert.equal(TONEMAP_FRAGMENT_SHADER.includes('uAmbientVoid'), true);
  });

  it('persiste ambientVoid en prefs v1', () => {
    const store = new Map<string, string>();
    const mockStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
    };
    const defaults = getDefaultSandboxPrefs();
    assert.equal(defaults.ambientVoid, 0.38);
    store.set(SANDBOX_PREFS_KEY, JSON.stringify({ ...defaults, ambientVoid: 0.12 }));
    const loaded = loadSandboxPrefs(mockStorage);
    assert.equal(loaded.ambientVoid, 0.12);
  });

  it('el polvo cubre los 8 octantes y el shader lo envuelve en torno a la cámara', () => {
    const layoutRadius = 260;
    const dust = buildAmbientDust(AMBIENT_DUST_COUNT, layoutRadius, 202610);
    const octants = new Uint32Array(8);
    let maxAbs = 0;
    for (let i = 0; i < dust.count; i++) {
      const x = dust.positions[i * 3]!;
      const y = dust.positions[i * 3 + 1]!;
      const z = dust.positions[i * 3 + 2]!;
      maxAbs = Math.max(maxAbs, Math.abs(x), Math.abs(y), Math.abs(z));
      const oct = (x >= 0 ? 1 : 0) | (y >= 0 ? 2 : 0) | (z >= 0 ? 4 : 0);
      octants[oct] = (octants[oct] ?? 0) + 1;
    }
    const minShare = dust.count * 0.08;
    for (let o = 0; o < 8; o++) {
      assert.ok((octants[o] ?? 0) >= minShare, `octante ${o} tiene ${octants[o]} partículas`);
    }
    assert.ok(maxAbs >= layoutRadius * 1.55, `extensión del polvo ${maxAbs} < ${layoutRadius * 1.55}`);

    assert.equal(AMBIENT_DUST_VERTEX_SHADER.includes('uCamTarget'), true);
    assert.equal(AMBIENT_DUST_VERTEX_SHADER.includes('uCamDist'), true);
    assert.equal(AMBIENT_DUST_VERTEX_SHADER.includes('uLayoutRadius'), true);
    assert.equal(AMBIENT_DUST_VERTEX_SHADER.includes('mod('), true);
    assert.equal(AMBIENT_DUST_VERTEX_SHADER.includes('uLayoutRadius * 3.2'), true);
    assert.equal(AMBIENT_DUST_VERTEX_SHADER.includes('uCamDist * 2.4'), true);
    assert.equal(
      AMBIENT_DUST_VERTEX_SHADER.includes('mod(aPos - uCamTarget + halfBox, boxSize) - halfBox + uCamTarget')
        || AMBIENT_DUST_VERTEX_SHADER.includes('mod(p - uCamTarget + vec3(halfBox), vec3(boxSize))'),
      true,
    );
  });

  it('las nebulosas L0 recortan el radio y normalizan intensidad', () => {
    const buffers = allocateSimulationBuffers(8, 0, 3);
    for (let i = 0; i < 8; i++) {
      buffers.nodeClusterL0[i] = i < 7 ? 0 : 1;
      buffers.nodePositions[i * 3] = i < 7 ? i : 180;
      buffers.nodePositions[i * 3 + 1] = 0;
      buffers.nodePositions[i * 3 + 2] = 0;
    }
    buffers.clusterRadii[0] = 18;
    buffers.clusterRadii[1] = 220;
    buffers.clusterColorsRgb[0] = 0.7;
    buffers.clusterColorsRgb[1] = 0.3;
    buffers.clusterColorsRgb[2] = 0.4;
    buffers.clusterColorsRgb[3] = 0.9;
    buffers.clusterColorsRgb[4] = 0.5;
    buffers.clusterColorsRgb[5] = 0.2;
    const cluster = (k: number): FieldCluster => ({
      index: k,
      id: `c${k}`,
      label: `C${k}`,
      sourceType: 'leiden',
      colorHex: '#88aaff',
      colorRgb: [0.5, 0.6, 1],
      centroid: [0, 0, 0],
      attractorStrength: 1,
      radius: 12,
      memberCount: 4,
      enabled: true,
    });
    const dataset: GraphDataset = {
      schemaVersion: 1,
      datasetId: 'synth-nebula',
      nodes: [],
      edges: [],
      clusters: [cluster(0), cluster(1), cluster(2)],
      buffers,
      generatedAt: 0,
    };
    const layoutRadius = 260;
    const nebulae = Array.from({ length: AMBIENT_NEBULA_MAX }, () => ({
      x: 0, y: 0, z: 0, r: 0, g: 0, b: 0, radius: 1, intensity: 1,
    }));
    const n = buildAmbientNebulae(dataset, nebulae, layoutRadius);
    assert.equal(n, 2);
    const cap = layoutRadius * 0.42;
    for (let i = 0; i < n; i++) {
      const neb = nebulae[i]!;
      assert.ok(neb.radius >= 28, `radio ${neb.radius} < 28`);
      assert.ok(neb.radius <= cap + 1e-6, `radio ${neb.radius} > ${cap}`);
      assert.ok(neb.intensity > 0 && neb.intensity <= 1);
    }
    const dense = nebulae.find((neb) => neb.x > 50);
    const compact = nebulae.find((neb) => neb.x <= 50);
    assert.ok(dense && compact);
    assert.ok(dense!.radius <= cap);
    assert.ok(dense!.intensity <= compact!.intensity + 1e-6);
  });

  it('el manifiesto del plugin permite iOS (isDesktopOnly: false)', () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
    const pluginManifest = JSON.parse(readFileSync(join(root, 'apps/obsidian-plugin/manifest.json'), 'utf8')) as {
      isDesktopOnly?: boolean;
    };
    assert.equal(pluginManifest.isDesktopOnly, false);
  });
});
