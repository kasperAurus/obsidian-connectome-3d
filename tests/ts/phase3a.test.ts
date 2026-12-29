import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  computeSafeFrame,
  computeSemanticClusterLabels,
  DEFAULT_SAFE_FRAME_MARGINS,
  orbitBasis,
  pointsInsideSafeRect,
  restoreSpanishAccents,
  type ClusterLabelNode,
} from '../../packages/core-graph/src/index.ts';
import { indiceMaestroToGraphDataset } from '../../apps/sandbox/src/private-indice.ts';

describe('Fase 3A · etiquetas semánticas TF-IDF', () => {
  it('da nombres distintos aunque todos los nodos compartan class/registro conversacion', () => {
    const nodes: ClusterLabelNode[] = [];
    const ids: number[] = [];
    const topics = [
      ['Concepto-Alfa-y-Beta', 'tema/alfa'],
      ['Concepto-Gamma', 'tema/gamma'],
      ['Concepto-Delta', 'tema/delta'],
    ];
    topics.forEach((tp, c) => {
      for (let i = 0; i < 12; i++) {
        nodes.push({
          label: 'nodo sintetico ' + i,
          degree: 2,
          registro: 'conversacion',
          ontologyClass: 'source',
          domain: 'conversacion',
          concepts: [tp[0]!],
          tags: ['reg/conversacion', 'fmt/conversacion', 'estado/curado', 'temporal/2025', tp[1]!],
        });
        ids.push(c);
      }
    });
    const labels = computeSemanticClusterLabels(nodes, ids, 3);
    assert.equal(labels.length, 3);
    const suffixes = labels.map((l) => l.replace(/^L\d+ · /, ''));
    assert.equal(new Set(suffixes).size, 3, labels.join(' | '));
    for (const l of labels) {
      assert.match(l, /^L\d · /);
      assert.doesNotMatch(l.toLowerCase(), /conversaci/);
    }
    assert.match(labels[0]!, /Alfa/);
    assert.match(labels[1]!, /Gamma/);
    assert.match(labels[2]!, /Delta/);
  });

  it('desambigua comunidades con el mismo término principal usando términos secundarios', () => {
    const nodes: ClusterLabelNode[] = [];
    const ids: number[] = [];
    for (let i = 0; i < 10; i++) {
      nodes.push({ label: 'a' + i, degree: 1, concepts: ['Memoria-y-Olvido'], tags: ['tema/sueno', 'reg/conversacion'] });
      ids.push(0);
    }
    for (let i = 0; i < 10; i++) {
      nodes.push({ label: 'b' + i, degree: 1, concepts: ['Memoria-y-Olvido'], tags: ['tema/identidad', 'reg/conversacion'] });
      ids.push(1);
    }
    const labels = computeSemanticClusterLabels(nodes, ids, 2);
    const suffixes = labels.map((l) => l.replace(/^L\d+ · /, ''));
    assert.notEqual(suffixes[0], suffixes[1], labels.join(' | '));
    assert.match(labels[0]!, /Sueño/);
    assert.match(labels[1]!, /Identidad/);
  });

  it('recurre al registro/clase normalizado solo si no hay términos semánticos', () => {
    const nodes: ClusterLabelNode[] = [
      { label: 'x1', degree: 1, registro: 'ficcion_escenica', tags: ['reg/ficcion-escenica', 'estado/curado', 'temporal/2021'] },
      { label: 'x2', degree: 1, registro: 'ficcion_escenica', tags: ['fmt/prosa', 'tono/lirico'] },
      { label: 'y1', degree: 1, ontologyClass: 'academico', tags: ['anio:2024', 'origen:demo'] },
    ];
    const labels = computeSemanticClusterLabels(nodes, [0, 0, 1], 2);
    assert.equal(labels[0], 'L1 · Ficción Escénica');
    assert.equal(labels[1], 'L2 · Académico');
  });

  it('pondera concepts por encima de etiquetas frecuentes', () => {
    const nodes: ClusterLabelNode[] = [];
    const ids: number[] = [];
    for (let i = 0; i < 8; i++) {
      nodes.push({ label: 'p' + i, degree: 1, concepts: ['Filosofia-y-Epistemologia'], tags: ['motivo/comparativa', 'tema/cultura'] });
      ids.push(0);
    }
    for (let i = 0; i < 8; i++) {
      nodes.push({ label: 'q' + i, degree: 1, concepts: ['Hardware-y-Dispositivos'], tags: ['motivo/comparativa'] });
      ids.push(1);
    }
    const labels = computeSemanticClusterLabels(nodes, ids, 2);
    assert.match(labels[0]!, /^L1 · Filosofía y Epistemología/);
    assert.match(labels[1]!, /^L2 · Hardware y Dispositivos/);
  });

  it('conserva concepts del índice maestro en los nodos del grafo', () => {
    const ds = indiceMaestroToGraphDataset({
      schema: 'connectome-v2.2',
      nodes: [
        { id: 'SYN-1', title: 'Nota sintética uno', class: 'escrito', registro: 'poesia', tags: ['tema/mar'], concepts: ['Naturaleza-y-Cosmos'] },
        { id: 'SYN-2', title: 'Nota sintética dos', class: 'escrito', registro: 'poesia', tags: ['tema/mar'], concepts: [] },
      ],
      edges: [{ source: 'SYN-1', target: 'SYN-2', predicate: 'related' }],
    });
    assert.deepEqual(ds.nodes[0]!.concepts, ['Naturaleza-y-Cosmos']);
    assert.equal(ds.nodes[1]!.concepts, undefined);
  });
});

describe('Fase 3A · normalización de diacríticos en español', () => {
  it('restaura acentos y conserva los ya presentes', () => {
    assert.equal(restoreSpanishAccents('ficcion escenica'), 'Ficción Escénica');
    assert.equal(restoreSpanishAccents('ficcion_escenica'), 'Ficción Escénica');
    assert.equal(restoreSpanishAccents('academico'), 'Académico');
    assert.equal(restoreSpanishAccents('conversacion'), 'Conversación');
    assert.equal(restoreSpanishAccents('psicologia'), 'Psicología');
    assert.equal(restoreSpanishAccents('Tecnología y Música'), 'Tecnología y Música');
    assert.equal(restoreSpanishAccents('Filosofía-y-Epistemología'), 'Filosofía y Epistemología');
    assert.equal(restoreSpanishAccents('habitos'), 'Hábitos');
  });

  it('agrupa variantes con y sin acento bajo la misma comunidad', () => {
    const nodes: ClusterLabelNode[] = [
      { label: 'a', degree: 1, tags: ['tema/tecnologia'] },
      { label: 'b', degree: 1, tags: ['Tecnología'] },
      { label: 'c', degree: 1, tags: ['tema/tecnología'] },
      { label: 'd', degree: 1, concepts: ['Biologia-Marina'] },
    ];
    const labels = computeSemanticClusterLabels(nodes, [0, 0, 0, 1], 2);
    assert.equal(labels[0], 'L1 · Tecnología');
    assert.match(labels[1]!, /Biología/);
  });
});

describe('Fase 3A · encuadre con márgenes seguros del HUD', () => {
  function projectNdcY(p: [number, number, number], target: [number, number, number], distance: number, fovDeg: number): number {
    const b = orbitBasis(0.62, 1.26);
    const ex = target[0] + distance * b.dir[0];
    const ey = target[1] + distance * b.dir[1];
    const ez = target[2] + distance * b.dir[2];
    const rx = p[0] - ex, ry = p[1] - ey, rz = p[2] - ez;
    const depth = -(b.dir[0] * rx + b.dir[1] * ry + b.dir[2] * rz);
    const sy = b.up[0] * rx + b.up[1] * ry + b.up[2] * rz;
    return sy / (depth * Math.tan((fovDeg * Math.PI) / 360));
  }

  it('mantiene el campo satélite superior bajo el margen superior del HUD', () => {
    // Nube central + satélite periférico desplazado hacia el "arriba" de la cámara.
    const b = orbitBasis(0.62, 1.26);
    const pts: number[] = [];
    for (let i = 0; i < 200; i++) {
      const a = (i / 200) * Math.PI * 2;
      pts.push(Math.cos(a) * 40, Math.sin(a) * 30, Math.sin(a * 3) * 25);
    }
    const sat: [number, number, number] = [b.up[0] * 150, b.up[1] * 150, b.up[2] * 150];
    for (let i = 0; i < 10; i++) pts.push(sat[0] + i * 0.3, sat[1], sat[2]);
    const positions = new Float32Array(pts);
    const nodeCount = positions.length / 3;
    const fovDeg = 52;
    const aspect = 16 / 9;

    const frame = computeSafeFrame({ positions, nodeCount, aspect, fovDeg });
    assert.ok(frame);
    const topLimit = 1 - 2 * DEFAULT_SAFE_FRAME_MARGINS.top;
    const bottomLimit = -1 + 2 * DEFAULT_SAFE_FRAME_MARGINS.bottom;
    let maxY = -Infinity;
    let minY = Infinity;
    for (let i = 0; i < nodeCount; i++) {
      const p: [number, number, number] = [positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!];
      const y = projectNdcY(p, frame!.target, frame!.distance, fovDeg);
      maxY = Math.max(maxY, y);
      minY = Math.min(minY, y);
    }
    assert.ok(maxY <= topLimit + 1e-6, 'satélite superior dentro del margen: ' + maxY + ' > ' + topLimit);
    assert.ok(minY >= bottomLimit - 1e-6, 'nodos inferiores dentro del margen inferior: ' + minY);
    assert.ok(
      pointsInsideSafeRect(
        Array.from({ length: nodeCount }, (_, i) => [positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!] as [number, number, number]),
        frame!.target,
        frame!.distance,
        aspect,
        fovDeg,
        DEFAULT_SAFE_FRAME_MARGINS,
      ),
    );

    // Sin márgenes, el mismo encuadre sería más cercano; con margen superior mayor el objetivo se desplaza.
    const noMargin = computeSafeFrame({ positions, nodeCount, aspect, fovDeg, margins: { top: 0, bottom: 0, side: 0 } });
    assert.ok(noMargin);
    assert.ok(frame!.distance > noMargin!.distance, 'los márgenes alejan la cámara');
    const shiftAlongUp =
      (frame!.target[0] - frame!.boundsCenter[0]) * b.up[0] +
      (frame!.target[1] - frame!.boundsCenter[1]) * b.up[1] +
      (frame!.target[2] - frame!.boundsCenter[2]) * b.up[2];
    assert.ok(shiftAlongUp > 0, 'el margen superior mayor desplaza el objetivo hacia arriba para bajar el contenido');
  });

  it('ignora nodos futuros y devuelve null sin nodos válidos', () => {
    const positions = new Float32Array([0, 0, 0, 10, 0, 0, 1000, 1000, 1000]);
    const frame = computeSafeFrame({ positions, nodeCount: 3, aspect: 1.5, fovDeg: 52, skip: (i) => i === 2 });
    assert.ok(frame);
    assert.equal(frame!.includedNodes, 2);
    assert.equal(computeSafeFrame({ positions, nodeCount: 3, aspect: 1, fovDeg: 52, skip: () => true }), null);
  });
});
