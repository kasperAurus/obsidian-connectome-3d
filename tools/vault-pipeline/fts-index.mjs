/**
 * Generador de búsqueda escalable (SQLite + FTS5 nativo de Node 22+/26),
 * índice ligero `indice.json` para Connectome 3D / Sandbox y cola `batch-requests.jsonl`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Construye `search-index.sqlite` con tabla virtual FTS5 + tablas relacionales.
 */
export function buildSqliteFtsIndex(sqlitePath, neuronas) {
  fs.mkdirSync(path.dirname(sqlitePath), { recursive: true });
  if (fs.existsSync(sqlitePath)) {
    fs.rmSync(sqlitePath, { force: true });
  }

  const db = new DatabaseSync(sqlitePath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;

    CREATE TABLE notes (
      uid TEXT PRIMARY KEY,
      class TEXT NOT NULL,
      title TEXT NOT NULL,
      domain TEXT NOT NULL,
      status TEXT NOT NULL,
      confidence TEXT NOT NULL,
      rel_path TEXT NOT NULL,
      created TEXT NOT NULL,
      updated TEXT NOT NULL,
      word_count INTEGER NOT NULL,
      source_sha256 TEXT NOT NULL,
      tags_json TEXT NOT NULL
    );

    CREATE TABLE edges (
      source_uid TEXT NOT NULL,
      target_title TEXT NOT NULL,
      predicate TEXT NOT NULL,
      weight REAL NOT NULL
    );
    CREATE INDEX idx_edges_src ON edges(source_uid);
    CREATE INDEX idx_edges_pred ON edges(predicate);

    CREATE VIRTUAL TABLE notes_fts USING fts5(
      uid UNINDEXED,
      title,
      class,
      domain,
      tags,
      body,
      tokenize = 'unicode61 remove_diacritics 2'
    );
  `);

  const insNode = db.prepare(`
    INSERT INTO notes (
      uid, class, title, domain, status, confidence, rel_path,
      created, updated, word_count, source_sha256, tags_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insFts = db.prepare(`
    INSERT INTO notes_fts (uid, title, class, domain, tags, body)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const insRel = db.prepare(`
    INSERT INTO edges (source_uid, target_title, predicate, weight)
    VALUES (?, ?, ?, ?)
  `);

  db.exec('BEGIN');
  try {
    for (const n of neuronas) {
      const cls = n.kind === 'moc-clase' ? 'moc' : n.kind === 'concepto-hub' ? 'concept' : 'source';
      insNode.run(
        n.id,
        cls,
        n.title,
        n.clase ?? 'referencia_general',
        'archived',
        'medium',
        n.relPath,
        '1970-01-01',
        '1970-01-01',
        n.metrics.wordCount,
        n.sha256 ?? '',
        JSON.stringify(n.tags),
      );
      insFts.run(n.id, n.title, cls, n.clase ?? '', n.tags.join(' '), n.ftsBody);

      for (const rel of n.relations) {
        insRel.run(n.id, rel.targetTitle ?? rel.targetId, rel.type, rel.weight);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  db.exec('PRAGMA optimize;');
  db.close();
}

/**
 * Construye `indice.json` ligero directamente compatible con Drag & Drop del Sandbox
 * (`{ schemaVersion, generatedAt, nodes: [...], edges: [...] }`).
 */
export function buildLightweightGraphIndex(indexPath, neuronas, futureConceptNodes) {
  const nodes = [];
  const edges = [];
  const seenEdgeKeys = new Set();

  for (const n of neuronas) {
    nodes.push({
      id: n.id,
      label: n.title,
      domain: n.clase,
      kind: n.kind,
      tags: n.tags,
      infoDensity: n.metrics.infoDensity,
      mtime: n.metrics.updateTime,
      isFuture: false,
    });
  }

  for (const fut of futureConceptNodes) {
    nodes.push({
      id: fut.id,
      label: fut.label,
      domain: 'conceptos-futuros',
      kind: 'concepto-futuro',
      tags: ['concepto-futuro'],
      infoDensity: 0.15,
      mtime: Math.floor(Date.now() / 1000),
      isFuture: true,
    });
  }

  for (const n of neuronas) {
    for (const rel of n.relations) {
      const a = n.id < rel.targetId ? n.id : rel.targetId;
      const b = n.id < rel.targetId ? rel.targetId : n.id;
      const key = `${a}::${b}`;
      if (seenEdgeKeys.has(key)) continue;
      seenEdgeKeys.add(key);
      edges.push({
        source: n.id,
        target: rel.targetId,
        weight: rel.weight,
        type: rel.type,
      });
    }
    for (const futName of n.futureConcepts) {
      const futId = `future:${futName.toLowerCase()}`;
      const key = `${n.id}::${futId}`;
      if (seenEdgeKeys.has(key)) continue;
      seenEdgeKeys.add(key);
      edges.push({
        source: n.id,
        target: futId,
        weight: 0.3,
        type: 'future',
      });
    }
  }

  const payload = {
    schemaVersion: 'indice.v1',
    generatedAt: new Date().toISOString(),
    nodeCount: nodes.length,
    edgeCount: edges.length,
    nodes,
    edges,
  };

  fs.mkdirSync(path.dirname(indexPath), { recursive: true });
  fs.writeFileSync(indexPath, JSON.stringify(payload), 'utf8');
  return { nodeCount: nodes.length, edgeCount: edges.length };
}

/**
 * Genera `batch-requests.jsonl` listo para enriquecimiento futuro vía Batch API
 * (resumen ejecutivo, refinamiento de clase/tags y relaciones `contradice`).
 */
export function buildBatchApiRequests(batchPath, neuronas) {
  fs.mkdirSync(path.dirname(batchPath), { recursive: true });
  const lines = [];
  for (const n of neuronas) {
    if (n.kind !== 'conversacion') continue;
    lines.push(
      JSON.stringify({
        custom_id: `enrich::${n.id}`,
        schema_target: 'neurona.v1',
        input: {
          id: n.id,
          title: n.title,
          current_clase: n.clase,
          current_tags: n.tags,
          excerpt: n.summary.excerpt.slice(0, 900),
          top_keywords: n.keywords.slice(0, 6).map((k) => k.term),
        },
        instructions:
          'Devuelve JSON estricto con { refinedTitle, summary2Sentences, clase, tags[3..5], keyConcepts[2..4] } conforme a neurona.v1.',
      }),
    );
  }
  fs.writeFileSync(batchPath, lines.join('\n') + '\n', 'utf8');
  return lines.length;
}
