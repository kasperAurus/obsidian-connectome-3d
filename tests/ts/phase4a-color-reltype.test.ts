import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_THEME_CONFIG,
  EDGE_FRAGMENT_SHADER,
  EDGE_VERTEX_SHADER,
  EdgeKindFlag,
  EdgeRelType,
  LEAF_EDGE_META_BIT,
  TONEMAP_FRAGMENT_SHADER,
  allocateSimulationBuffers,
  fillEdgeRelTypes,
  hexToLinearRgb,
  hexToSrgbRgb,
  linearChannelToSrgb,
  linearSrgbToOklab,
  mixOklchShortestArc,
  mixSrgbViaOklch,
  oklabToLinearSrgb,
  oklabToOklch,
  packEdgeMetaW,
  predicateToRelType,
  resolveFramebufferClearColor,
  resolveHdrGain,
  resolveToneMapper,
  ribbonCoreMask,
  ribbonEnergyCompensation,
  srgbChannelToLinear,
  srgbToLinearRgb,
  srgbToOklab,
  stableRibbonPerp,
  tpdfIgnDither,
  unpackEdgeMetaW,
  type GraphEdge,
} from '../../packages/core-graph/src/index.ts';

function almostEqual(a: number, b: number, eps = 1e-5): boolean {
  return Math.abs(a - b) <= eps;
}

describe('Fase 4A · sRGB ↔ lineal', () => {
  it('hace round-trip de canales y distingue #03050a de negro', () => {
    for (const x of [0, 0.003, 0.04045, 0.18, 0.5, 0.85, 1]) {
      const back = linearChannelToSrgb(srgbChannelToLinear(x));
      assert.ok(almostEqual(back, x, 2e-5), `round-trip ${x} -> ${back}`);
    }
    const holo = hexToSrgbRgb('#03050a');
    const black = hexToSrgbRgb('#000000');
    assert.ok(holo[0] > 0 && holo[2] > holo[0]);
    assert.notDeepEqual(holo, black);
    const lin = hexToLinearRgb('#03050a');
    const linBlack = hexToLinearRgb('#000000');
    assert.ok(lin[2] > linBlack[2]);
    assert.ok(lin[0] < holo[0], 'el fondo lineal es más oscuro que el sRGB');
    const clearHdr = resolveFramebufferClearColor('#03050a', true);
    const clearLdr = resolveFramebufferClearColor('#03050a', false);
    assert.ok(almostEqual(clearLdr[0], holo[0]));
    assert.ok(almostEqual(clearHdr[0], lin[0]));
    assert.notDeepEqual(clearHdr, resolveFramebufferClearColor('#000000', true));
  });
});

describe('Fase 4A · OKLab y ecotonos OKLCH', () => {
  it('OKLab ↔ linear sRGB conserva primarios y evita el valle gris cian↔magenta', () => {
    const samples: Array<[number, number, number]> = [
      [0.10, 0.85, 0.98],
      [0.92, 0.18, 0.62],
      [0.08, 0.78, 0.98],
      [0.98, 0.22, 0.28],
    ];
    for (const srgb of samples) {
      const lin = srgbToLinearRgb(srgb);
      const lab = linearSrgbToOklab(lin);
      const back = oklabToLinearSrgb(lab);
      assert.ok(almostEqual(back[0], lin[0], 2e-4), `R ${lin[0]} vs ${back[0]}`);
      assert.ok(almostEqual(back[1], lin[1], 2e-4), `G ${lin[1]} vs ${back[1]}`);
      assert.ok(almostEqual(back[2], lin[2], 2e-4), `B ${lin[2]} vs ${back[2]}`);
    }

    const cyan: [number, number, number] = [0.08, 0.78, 0.98];
    const magenta: [number, number, number] = [0.92, 0.18, 0.62];
    const oklchMid = mixSrgbViaOklch(cyan, magenta, 0.5);
    const srgbMid: [number, number, number] = [
      (cyan[0] + magenta[0]) * 0.5,
      (cyan[1] + magenta[1]) * 0.5,
      (cyan[2] + magenta[2]) * 0.5,
    ];
    const chroma = (rgb: [number, number, number]): number => {
      const lab = linearSrgbToOklab(rgb);
      return Math.hypot(lab[1], lab[2]);
    };
    assert.ok(
      chroma(oklchMid) > chroma(srgbMid) * 1.35,
      `mid OKLCH chroma ${chroma(oklchMid).toFixed(3)} debe superar sRGB ${chroma(srgbMid).toFixed(3)}`,
    );
    const midLab = linearSrgbToOklab(oklchMid);
    const midHue = oklabToOklch(midLab)[2];
    assert.ok(midHue > 230 && midHue < 310, `el arco corto cian↔magenta pasa por azul/violeta, hue=${midHue.toFixed(1)}`);

    const lch0 = oklabToOklch(srgbToOklab(cyan));
    const lch1 = oklabToOklch(srgbToOklab(magenta));
    const mixed = mixOklchShortestArc(lch0, lch1, 0.5);
    assert.ok(mixed[1] > Math.min(lch0[1], lch1[1]) * 0.85);
  });
});

describe('Fase 4A · relType y empaquetado aMeta.w', () => {
  it('mapea predicados a los IDs del shader y no pisa flags ni leafBit', () => {
    assert.equal(predicateToRelType(undefined), 0);
    assert.equal(predicateToRelType('parent'), EdgeRelType.PARENT);
    assert.equal(predicateToRelType('extends'), EdgeRelType.PARENT);
    assert.equal(predicateToRelType('concepts'), EdgeRelType.CONCEPTS);
    assert.equal(predicateToRelType('entities'), EdgeRelType.ENTITIES);
    assert.equal(predicateToRelType('sources'), EdgeRelType.SOURCES);
    assert.equal(predicateToRelType('continues'), EdgeRelType.CONTINUES);
    assert.equal(predicateToRelType('related'), EdgeRelType.RELATED);
    assert.equal(predicateToRelType('supports'), EdgeRelType.RELATED);
    assert.equal(predicateToRelType('contradicts'), EdgeRelType.CONTRADICTS);
    assert.equal(predicateToRelType('#tag'), EdgeRelType.TAG);
    assert.equal(predicateToRelType('project'), EdgeRelType.PROJECT);

    const flags = EdgeKindFlag.EXPLICIT_LINK | EdgeKindFlag.SHARED_TAG | EdgeKindFlag.TYPED_PREDICATE;
    const packed = packEdgeMetaW(flags, EdgeRelType.CONTINUES, LEAF_EDGE_META_BIT);
    const unpacked = unpackEdgeMetaW(packed);
    assert.equal(unpacked.kindFlags, flags);
    assert.equal(unpacked.relType, EdgeRelType.CONTINUES);
    assert.equal(unpacked.leafBit, LEAF_EDGE_META_BIT);
    assert.equal((packed >> 8) & 15, EdgeRelType.CONTINUES);
    assert.equal(packed & 255, flags);
    assert.equal((packed & 65536) !== 0, true);

    const absent = packEdgeMetaW(EdgeKindFlag.EXPLICIT_LINK, 0, 0);
    assert.equal(unpackEdgeMetaW(absent).relType, 0);
    assert.equal(unpackEdgeMetaW(absent).kindFlags, EdgeKindFlag.EXPLICIT_LINK);

    const buffers = allocateSimulationBuffers(2, 3, 1);
    buffers.edgeKindFlags.set([
      EdgeKindFlag.EXPLICIT_LINK | EdgeKindFlag.TYPED_PREDICATE,
      EdgeKindFlag.SHARED_TAG,
      EdgeKindFlag.EXPLICIT_LINK,
    ]);
    const edges: GraphEdge[] = [
      { index: 0, sourceIndex: 0, targetIndex: 1, weight: 0.8, kindFlags: buffers.edgeKindFlags[0]!, predicate: 'continues' },
      { index: 1, sourceIndex: 0, targetIndex: 1, weight: 0.3, kindFlags: buffers.edgeKindFlags[1]! },
      { index: 2, sourceIndex: 1, targetIndex: 0, weight: 0.4, kindFlags: buffers.edgeKindFlags[2]! },
    ];
    fillEdgeRelTypes(buffers, edges);
    assert.equal(buffers.edgeRelType[0], EdgeRelType.CONTINUES);
    assert.equal(buffers.edgeRelType[1], EdgeRelType.TAG);
    assert.equal(buffers.edgeRelType[2], EdgeRelType.NONE);

    assert.equal(EDGE_VERTEX_SHADER.includes('(packed >> 8) & 15'), true);
    assert.equal(EDGE_VERTEX_SHADER.includes('relType == 5 || relType == 7'), true);
  });
});

describe('Fase 4A · clearColor, hdrExposure y toneMapper', () => {
  it('cablea defaults 3C, ganancia desde hdrExposure y shaders de salida sRGB', () => {
    assert.equal(DEFAULT_THEME_CONFIG.hdrExposure, 1.08);
    assert.equal(DEFAULT_THEME_CONFIG.toneMapper, 'peak');
    assert.equal(resolveToneMapper(undefined), 'peak');
    assert.equal(resolveToneMapper('agx'), 'agx');
    const gain = resolveHdrGain(1.08, 'peak');
    assert.ok(gain > 1.2 && gain < 1.4, `gain default=${gain}`);
    assert.ok(resolveHdrGain(1.4, 'peak') > gain);
    assert.equal(resolveHdrGain(1.08, 'agx'), 1.08);

    assert.equal(TONEMAP_FRAGMENT_SHADER.includes('uHdrGain'), true);
    assert.equal(TONEMAP_FRAGMENT_SHADER.includes('uToneMapper'), true);
    assert.equal(TONEMAP_FRAGMENT_SHADER.includes('linearToSrgb'), true);
    assert.equal(TONEMAP_FRAGMENT_SHADER.includes('0.5 / 255.0'), true);
    assert.equal(TONEMAP_FRAGMENT_SHADER.includes('agxPunchy'), true);
    assert.equal(TONEMAP_FRAGMENT_SHADER.includes('1.38'), false);

    const dither = tpdfIgnDither(12.3, 44.8);
    assert.ok(Math.abs(dither) <= 0.5 / 255 + 1e-9);
  });
});

describe('Fase 4A · AA fwidth y fallback de perpendicular', () => {
  it('el fragment usa fwidth(vSide) y el fallback no colapsa a (0,1) inestable', () => {
    assert.equal(EDGE_FRAGMENT_SHADER.includes('fwidth(vSide)'), true);
    assert.equal(EDGE_FRAGMENT_SHADER.includes('oklabToLinearSrgb'), true);
    assert.equal(EDGE_VERTEX_SHADER.includes('vec2(0.0, 1.0)'), false);
    assert.equal(EDGE_VERTEX_SHADER.includes('mixOklchShortest'), true);

    const core = ribbonCoreMask(0.2, 0.7, 0.8);
    const rim = ribbonCoreMask(1.6, 0.7, 0.8);
    assert.ok(core > 0.9);
    assert.ok(rim < 0.15);
    const eThin = ribbonEnergyCompensation(0.52, 1.1);
    const eWide = ribbonEnergyCompensation(2.4, 1.1);
    assert.ok(eThin < eWide);
    assert.ok(eThin > 0.3 && eWide <= 1);

    const stable = stableRibbonPerp(0, 0, 4, 0);
    assert.ok(almostEqual(stable[0], 0) && almostEqual(stable[1], 1));
    const fallback = stableRibbonPerp(0, 0, 0, 0);
    assert.deepEqual(fallback, [1, 0]);
    const live = stableRibbonPerp(3, 0, 0, 1);
    assert.ok(almostEqual(live[0], 0) && almostEqual(live[1], 1));
  });
});
