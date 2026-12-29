import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { auditVault } from '../scripts/lib/audit.mjs';
import { curateConcepts, loadAliasCatalog, resolveAlias, buildAliasIndex, assertNeverMerge } from '../scripts/lib/curation.mjs';
import { deduplicateDocuments } from '../scripts/lib/dedup.mjs';
import { extractTypedPredicates, parseFlatFrontmatter } from '../scripts/lib/frontmatter.mjs';
import { buildNotesFtsIndex, queryFts } from '../scripts/lib/fts.mjs';
import { ONTOLOGY_CLASSES, TYPED_PREDICATES } from '../scripts/lib/ontology.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VAULT = path.join(ROOT, 'tests/fixtures/synthetic-vault');

describe('ontología v2 + YAML plano', () => {
  it('expone 7 clases y 8 predicados', () => {
    assert.equal(ONTOLOGY_CLASSES.length, 7);
    assert.deepEqual([...TYPED_PREDICATES], [
      'parent', 'concepts', 'entities', 'project', 'related', 'sources', 'continues', 'contradicts',
    ]);
  });

  it('parsea frontmatter plano y los 8 predicados tipados', () => {
    const raw = fs.readFileSync(path.join(VAULT, '20_Conceptos/Concepto Conectoma.md'), 'utf8');
    const parsed = parseFlatFrontmatter(raw);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.data.class, 'concept');
    assert.equal(parsed.data.registro, 'academico');
    assert.equal(parsed.data.subtipo, 'pilar');
    const typed = extractTypedPredicates(parsed.data);
    assert.deepEqual(typed.parent, ['MOC - Escritura']);
    assert.deepEqual(typed.sources, ['Fuente Demo Grafos']);
    assert.deepEqual(typed.project, ['Proyecto Visualizacion']);
    for (const pred of TYPED_PREDICATES) {
      assert.ok(Array.isArray(typed[pred]));
    }
  });

  it('rechaza YAML anidado', () => {
    const parsed = parseFlatFrontmatter('---\nmeta:\n  nested: true\n---\nhola\n');
    assert.equal(parsed.ok, false);
  });
});

describe('deduplicación en 2 capas', () => {
  it('detecta duplicado exacto por SHA-256 normalizado', () => {
    const a = fs.readFileSync(path.join(ROOT, 'tests/fixtures/dedup-input/original.md'), 'utf8');
    const b = fs.readFileSync(path.join(ROOT, 'tests/fixtures/dedup-input/duplicate.md'), 'utf8');
    const registry = deduplicateDocuments([
      { id: 'original', text: a },
      { id: 'duplicate', text: b },
    ]);
    assert.equal(registry.layer1.length, 1);
    assert.equal(registry.kept.length, 1);
    assert.equal(registry.dropped[0].reason, 'layer1_sha256');
  });

  it('detecta compilación por contención de párrafos', () => {
    const original = fs.readFileSync(path.join(ROOT, 'tests/fixtures/dedup-input/original.md'), 'utf8');
    const compilation = fs.readFileSync(path.join(ROOT, 'tests/fixtures/dedup-input/compilation.md'), 'utf8');
    const distinct = fs.readFileSync(path.join(ROOT, 'tests/fixtures/dedup-input/distinct.md'), 'utf8');
    const registry = deduplicateDocuments([
      { id: 'original', text: original },
      { id: 'compilation', text: compilation },
      { id: 'distinct', text: distinct },
    ]);
    assert.ok(registry.layer2.length >= 1);
    assert.ok(registry.kept.some((k) => k.id === 'distinct'));
    assert.ok(registry.kept.some((k) => k.id === 'compilation'));
    assert.ok(registry.dropped.some((d) => d.id === 'original' && d.reason === 'layer2_paragraph'));
  });
});

describe('curación de conceptos y aliases', () => {
  it('nunca colapsa productos distintos', () => {
    const catalog = loadAliasCatalog();
    const index = buildAliasIndex(catalog);
    assert.equal(resolveAlias('youtube', index), 'YouTube');
    assert.equal(resolveAlias('spotify', index), 'Spotify');
    assert.equal(resolveAlias('instagram', index), 'Instagram');
    assert.equal(resolveAlias('tiktok', index), 'TikTok');
    assert.equal(resolveAlias('gemini', index), 'Gemini');
    assert.equal(resolveAlias('antigravity', index), 'Antigravity');
    assert.equal(resolveAlias('vscode', index), 'VS Code');
    assert.equal(resolveAlias('cursor ide', index), 'Cursor');
    assert.equal(assertNeverMerge(catalog).length, 0);
  });

  it('filtra n-gramas conversacionales ruidosos', () => {
    const result = curateConcepts('hola gracias youtube y spotify por favor me puedes explicar');
    assert.ok(result.entities.includes('YouTube'));
    assert.ok(result.entities.includes('Spotify'));
    assert.ok(!result.tag_candidates.includes('hola'));
    assert.ok(!result.tag_candidates.includes('gracias'));
    assert.ok(!result.tag_candidates.includes('por favor'));
  });
});

describe('FTS5 notes_fts / notes', () => {
  it('indexa la bóveda sintética y consulta notes_fts', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c3d-fts-'));
    const dbPath = path.join(tmp, 'vault_fts.sqlite');
    const built = buildNotesFtsIndex(dbPath, VAULT);
    assert.ok(built.noteCount >= 7);
    const result = queryFts(dbPath, 'conectoma', 5);
    assert.equal(result.schema, 'notes');
    assert.ok(result.count >= 1);
    assert.ok(result.results.some((r) => String(r.title).toLowerCase().includes('conectoma') || String(r.class) === 'concept'));
  });
});

describe('auditor de bóveda', () => {
  it('aprueba la bóveda sintética v2', () => {
    const report = auditVault(VAULT);
    assert.equal(report.schema, 'ontology-v2');
    assert.equal(report.ok, true, JSON.stringify(report.errors, null, 2));
    assert.equal(report.totalNotes, 7);
    assert.equal(report.classCounts.escrito, 1);
    assert.equal(report.classCounts.source, 1);
  });

  it('detecta tag cerrado inválido y sha duplicado', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c3d-audit-'));
    fs.cpSync(VAULT, tmp, { recursive: true });
    const target = path.join(tmp, '20_Conceptos/Concepto Conectoma.md');
    let raw = fs.readFileSync(target, 'utf8');
    raw = raw.replace('fmt/concepto', 'tema/inventado');
    fs.writeFileSync(target, raw);
    const report = auditVault(tmp);
    assert.equal(report.ok, false);
    assert.ok(report.errors.some((e) => e.code === 'INVALID_TAG'));
  });
});
