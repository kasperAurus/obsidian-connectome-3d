import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  allocateSimulationBuffers,
  buildUndirectedNeighborSets,
  cocitationScore,
  computeNewNodeStartIndex,
  cosineSimilarity,
  packNewNodesAtEnd,
} from '../../packages/core-graph/src/index.ts';
import { parseTypedPredicates } from '../../packages/core-graph/src/ontology.ts';
import { buildVaultGraphDataset } from '../../apps/obsidian-plugin/src/vault-graph.ts';

describe('co-citación y cosine', () => {
  it('calcula co-citación real (no hardcode 0)', () => {
    const pairs = [
      { source: 0, target: 2, hasExplicitLink: true },
      { source: 1, target: 2, hasExplicitLink: true },
      { source: 0, target: 3, hasExplicitLink: true },
      { source: 1, target: 3, hasExplicitLink: true },
    ];
    const neigh = buildUndirectedNeighborSets(4, pairs);
    const score = cocitationScore(neigh, 0, 1);
    assert.ok(score > 0.9, `score=${score}`);
    assert.equal(cocitationScore(neigh, 0, 2) >= 0, true);
  });

  it('calcula cosine cuando hay embeddings', () => {
    assert.ok(cosineSimilarity([1, 0, 0], [1, 0, 0]) > 0.99);
    assert.ok(cosineSimilarity([1, 0], [0, 1]) < 0.01);
  });
});

describe('newNodeStartIndex incremental', () => {
  it('empaqueta nodos nuevos al final y reporta el índice inicial correcto', () => {
    const buffers = allocateSimulationBuffers(4, 2, 4);
    const dataset = {
      nodes: [
        { index: 0, id: 'new-a' },
        { index: 1, id: 'old-a' },
        { index: 2, id: 'new-b' },
        { index: 3, id: 'old-b' },
      ],
      edges: [
        { index: 0, sourceIndex: 0, targetIndex: 1 },
        { index: 1, sourceIndex: 2, targetIndex: 3 },
      ],
      buffers,
    };
    buffers.edgeSources[0] = 0;
    buffers.edgeTargets[0] = 1;
    buffers.edgeSources[1] = 2;
    buffers.edgeTargets[1] = 3;
    const prev = new Set(['old-a', 'old-b']);
    const start = packNewNodesAtEnd(dataset, prev);
    assert.equal(start, 2);
    assert.deepEqual(dataset.nodes.map((n) => n.id), ['old-a', 'old-b', 'new-a', 'new-b']);
    assert.equal(computeNewNodeStartIndex(dataset.nodes.map((n) => n.id), prev), 2);
    assert.equal(dataset.edges[0]!.sourceIndex >= 2 || dataset.edges[0]!.targetIndex >= 2, true);
  });
});

describe('vault-graph contra fixture sintético', () => {
  it('expone class, registro, predicados e indice.json', () => {
    const files = [
      note('10_MOCs/MOC - Escritura.md', 'MOC - Escritura', { class: 'moc', domain: 'escritura_comunicacion', tags: ['dom/escritura_comunicacion'] }),
      note('20_Conceptos/Concepto Conectoma.md', 'Concepto Conectoma', {
        class: 'concept',
        subtipo: 'pilar',
        registro: 'academico',
        domain: 'grafos_3d',
        source_id: 'con:conectoma',
        source_sha256: 'abc',
        parent: ['[[MOC - Escritura]]'],
        sources: ['[[Fuente Demo Grafos]]'],
        related: ['[[Sintesis Grafo]]'],
        tags: ['dom/grafos_3d'],
      }),
      note('50_Sintesis/Sintesis Grafo.md', 'Sintesis Grafo', {
        class: 'synthesis',
        registro: 'prosa_reflexiva',
        related: ['[[Concepto Conectoma]]'],
        tags: ['dom/grafos_3d'],
      }),
      note('90_Fuentes/chat/2026/01/Fuente Demo Grafos.md', 'Fuente Demo Grafos', {
        class: 'source',
        registro: 'conversacion',
        tags: ['dom/grafos_3d'],
      }),
    ];

    const app = makeApp(files);
    const ds = buildVaultGraphDataset(app as never, {
      indiceMeta: { schemaVersion: 2, nodeCount: 4, edgeCount: 3 },
      embeddings: new Map([
        ['20_Conceptos/Concepto Conectoma.md', [1, 0, 0]],
        ['50_Sintesis/Sintesis Grafo.md', [0.9, 0.1, 0]],
      ]),
    });

    const concept = ds.nodes.find((n) => n.label === 'Concepto Conectoma');
    assert.ok(concept);
    assert.equal(concept!.ontologyClass, 'concept');
    assert.equal(concept!.registro, 'academico');
    assert.equal(concept!.subtipo, 'pilar');
    assert.equal(concept!.sourceId, 'con:conectoma');
    assert.ok((concept!.typedOutgoing ?? []).some((l) => l.predicate === 'parent'));
    assert.equal(ds.ontologyVersion, 2);
    assert.equal(ds.indiceMeta?.nodeCount, 4);
    assert.ok(ds.edges.some((e) => (e.predicate ?? '') === 'parent' || (e.predicate ?? '') === 'related'));
    const typed = parseTypedPredicates({ parent: ['[[MOC - Escritura]]'] });
    assert.deepEqual(typed.parent, ['MOC - Escritura']);
  });
});

function note(path: string, basename: string, frontmatter: Record<string, unknown>) {
  return {
    path,
    basename,
    stat: { size: 120, mtime: Date.parse('2026-01-03') },
    frontmatter,
  };
}

function makeApp(files: Array<{ path: string; basename: string; stat: { size: number; mtime: number }; frontmatter: Record<string, unknown> }>) {
  const byBase = new Map(files.map((f) => [f.basename, f]));
  const resolvedLinks: Record<string, Record<string, number>> = {};
  for (const f of files) {
    resolvedLinks[f.path] = {};
    const typed = parseTypedPredicates(f.frontmatter);
    for (const list of Object.values(typed)) {
      for (const target of list) {
        const dest = byBase.get(target);
        if (dest) resolvedLinks[f.path]![dest.path] = 1;
      }
    }
  }
  return {
    vault: {
      getName: () => 'synthetic',
      getMarkdownFiles: () => files,
    },
    metadataCache: {
      unresolvedLinks: {},
      resolvedLinks,
      getFileCache: (file: { path: string }) => {
        const found = files.find((f) => f.path === file.path);
        return found ? { frontmatter: found.frontmatter, tags: [], headings: [] } : null;
      },
      getFirstLinkpathDest: (link: string) => byBase.get(link) ?? null,
    },
  };
}
