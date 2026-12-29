import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { App } from 'obsidian';
import {
  buildVaultGraphDataset,
  resolveRegistryId,
  resolveSphereLabel,
} from '../../apps/obsidian-plugin/src/vault-graph.ts';
import {
  fetchPrivateIndice,
  indiceMaestroToGraphDataset,
  isIndiceMaestro,
  parseSandboxGraphJson,
  wantsPrivateSource,
} from '../../apps/sandbox/src/private-indice.ts';
import { parseJsonGraphDataset } from '../../apps/sandbox/src/corpus.ts';
import { EdgeKindFlag } from '../../packages/core-graph/src/index.ts';

const here = path.dirname(fileURLToPath(import.meta.url));

interface FakeFile {
  path: string;
  basename: string;
  stat: { size: number; mtime: number };
}

function makeApp(
  notes: Array<{ path: string; frontmatter: Record<string, unknown> }>,
  typedDest: Record<string, string> = {},
): App {
  const files: FakeFile[] = notes.map((n) => ({
    path: n.path,
    basename: n.path.split('/').pop()!.replace(/\.md$/, ''),
    stat: { size: 500, mtime: 1_700_000_000_000 },
  }));
  const byPath = new Map(notes.map((n) => [n.path, n.frontmatter]));
  const app = {
    vault: {
      getMarkdownFiles: () => files,
      getName: () => 'synthetic-vault',
    },
    metadataCache: {
      getFileCache: (file: FakeFile) => ({ frontmatter: byPath.get(file.path) ?? {} }),
      unresolvedLinks: {},
      resolvedLinks: {},
      getFirstLinkpathDest: (link: string) => {
        const dest = typedDest[link];
        return dest ? files.find((f) => f.path === dest) ?? null : null;
      },
    },
  };
  return app as unknown as App;
}

describe('vault-graph: etiquetas legibles desde YAML', () => {
  it('prefiere frontmatter.titulo y luego frontmatter.title sobre file.basename', () => {
    assert.equal(resolveSphereLabel({ titulo: '  Título limpio ' }, 'ESC-0001-slug'), 'Título limpio');
    assert.equal(resolveSphereLabel({ title: 'Chat limpio' }, 'CHAT-0001-slug'), 'Chat limpio');
    assert.equal(resolveSphereLabel({ titulo: '   ', title: 'Alterno' }, 'ESC-0002-slug'), 'Alterno');
    assert.equal(resolveSphereLabel({ titulo: 42 }, 'ESC-0003-slug'), 'ESC-0003-slug');
    assert.equal(resolveSphereLabel(null, 'ESC-0004-slug'), 'ESC-0004-slug');
  });

  it('conserva el ID de registro desde frontmatter.id o el prefijo del basename', () => {
    assert.equal(resolveRegistryId({ id: 'ESC-0001' }, 'ESC-0001-slug'), 'ESC-0001');
    assert.equal(resolveRegistryId({}, 'CHAT-0042-slug-largo'), 'CHAT-0042');
    assert.equal(resolveRegistryId(null, 'Nota sin registro'), 'Nota sin registro');
  });

  it('usa el título YAML como label del nodo sin perder id de ruta ni registro', () => {
    const app = makeApp(
      [
        {
          path: '60_Escritos/poesia/0000/ESC-0001-pieza-a.md',
          frontmatter: {
            id: 'ESC-0001',
            titulo: 'Pieza sintética A',
            source_id: 'sintetico:1',
            related: ['[[ESC-0002-pieza-b]]'],
          },
        },
        {
          path: '90_Fuentes/chat/0000/CHAT-0001-chat-b.md',
          frontmatter: { id: 'CHAT-0001', title: 'Chat sintético B' },
        },
        {
          path: '60_Escritos/notas/0000/ESC-0002-pieza-b.md',
          frontmatter: { titulo: '' },
        },
      ],
      { 'ESC-0002-pieza-b': '60_Escritos/notas/0000/ESC-0002-pieza-b.md' },
    );
    const ds = buildVaultGraphDataset(app);
    const a = ds.nodes.find((n) => n.id === '60_Escritos/poesia/0000/ESC-0001-pieza-a.md')!;
    const b = ds.nodes.find((n) => n.id === '90_Fuentes/chat/0000/CHAT-0001-chat-b.md')!;
    const c = ds.nodes.find((n) => n.id === '60_Escritos/notas/0000/ESC-0002-pieza-b.md')!;
    assert.equal(a.label, 'Pieza sintética A');
    assert.equal(a.registryId, 'ESC-0001');
    assert.equal(a.sourceId, 'sintetico:1');
    assert.equal(a.hostRef, a.id);
    assert.equal(b.label, 'Chat sintético B');
    assert.equal(b.registryId, 'CHAT-0001');
    assert.equal(c.label, 'ESC-0002-pieza-b');
    assert.equal(c.registryId, 'ESC-0002');

    // El predicado tipado se resolvió por el wikilink y muestra la etiqueta legible del destino.
    const rel = a.typedOutgoing?.find((l) => l.predicate === 'related');
    assert.ok(rel);
    assert.equal(rel!.targetId, c.id);
    assert.equal(rel!.targetLabel, 'ESC-0002-pieza-b');
    const incoming = c.typedIncoming?.find((l) => l.predicate === 'related');
    assert.ok(incoming);
    assert.equal(incoming!.sourceId, a.id);
    assert.equal(incoming!.sourceLabel, 'Pieza sintética A');
  });
});

describe('sandbox: adaptador indice-maestro.json -> GraphDataset', () => {
  const text = readFileSync(path.join(here, '..', 'fixtures', 'indice-maestro-sintetico.json'), 'utf8');

  it('detecta el formato de índice maestro', () => {
    assert.equal(isIndiceMaestro(JSON.parse(text)), true);
    assert.equal(isIndiceMaestro({ nodes: [{ id: 'a', label: 'A' }], edges: [] }), false);
  });

  it('muestra títulos limpios, conserva el ID de registro y resuelve aristas por fname o id', () => {
    const ds = parseSandboxGraphJson(text, 'indice-maestro-sintetico.json');
    assert.equal(ds.nodes.length, 4);
    const byReg = new Map(ds.nodes.map((n) => [n.registryId, n]));
    assert.equal(byReg.get('ESC-0001')!.label, 'Pieza sintética A');
    assert.equal(byReg.get('CHAT-0001')!.label, 'Chat sintético B');
    // Sin título: cae al ID de registro, nunca a undefined.
    assert.equal(byReg.get('CON-0001')!.label, 'CON-0001');
    assert.equal(byReg.get('MOC-0001')!.label, 'MOC-0001');
    assert.equal(byReg.get('ESC-0001')!.registro, 'poesia');
    assert.equal(byReg.get('ESC-0001')!.ontologyClass, 'escrito');
    assert.ok(byReg.get('ESC-0001')!.tags?.includes('alfa'));

    // 6 aristas: 1 destino inexistente descartado, 1 recíproca fusionada => 4 aristas.
    assert.equal(ds.edges.length, 4);
    const typed = ds.edges.filter((e) => (e.kindFlags & EdgeKindFlag.TYPED_PREDICATE) !== 0);
    assert.equal(typed.length, 4);
    const preds = ds.edges.map((e) => e.predicate).sort();
    assert.deepEqual(preds, ['concepts', 'concepts', 'parent', 'related']);
    const related = ds.edges.find((e) => e.predicate === 'related')!;
    assert.equal(related.weight, 0.5);
    assert.ok((related.kindFlags & EdgeKindFlag.BIDIRECTIONAL) !== 0);

    const esc = byReg.get('ESC-0001')!;
    assert.ok(esc.typedOutgoing?.some((l) => l.predicate === 'concepts' && l.targetLabel === 'CON-0001'));
    assert.equal(ds.indiceMeta?.schemaVersion, 'connectome-v2.1');
    assert.equal(ds.buffers.nodeCount, 4);
  });

  it('mantiene el importador genérico para JSON { nodes, edges }', () => {
    const generic = JSON.stringify({ nodes: [{ id: 'x', label: 'X' }, { id: 'y', label: 'Y' }], edges: [{ source: 'x', target: 'y' }] });
    const ds = parseSandboxGraphJson(generic, 'generic.json');
    assert.equal(ds.nodes.length, 2);
    assert.equal(ds.edges.length, 1);
    assert.equal(parseJsonGraphDataset(generic, 'generic.json').nodes[0]!.label, 'X');
    assert.throws(() => indiceMaestroToGraphDataset({ nodes: [] }));
  });

  it('sin /private-indice.json devuelve null sin lanzar (fallback sintético)', async () => {
    const notFound = (async () => new Response('not found', { status: 404 })) as unknown as typeof fetch;
    assert.equal(await fetchPrivateIndice(notFound), null);
    const spaFallback = (async () => new Response('<!doctype html><html></html>', { status: 200 })) as unknown as typeof fetch;
    assert.equal(await fetchPrivateIndice(spaFallback), null);
    const networkError = (async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    assert.equal(await fetchPrivateIndice(networkError), null);
    const ok = (async () => new Response(text, { status: 200 })) as unknown as typeof fetch;
    const ds = await fetchPrivateIndice(ok);
    assert.ok(ds);
    assert.equal(ds!.nodes.length, 4);
    assert.equal(wantsPrivateSource('?source=private'), true);
    assert.equal(wantsPrivateSource(''), false);
  });
});
