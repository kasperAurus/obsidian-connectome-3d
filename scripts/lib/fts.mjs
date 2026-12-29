/**
 * Índice SQLite FTS5 canónico: tablas `notes` + `notes_fts`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseFlatFrontmatter } from './frontmatter.mjs';
import { canonicalizeClass } from './ontology.mjs';

export function detectFtsSchema(db) {
  const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type IN ('table', 'view')`).all().map((r) => r.name);
  if (tables.includes('notes_fts') && tables.includes('notes')) return 'notes';
  if (tables.includes('neuronas_fts') && tables.includes('neuronas')) return 'neuronas';
  return null;
}

export function queryFts(dbPath, query, limit = 10) {
  const t0 = performance.now();
  const db = new DatabaseSync(dbPath, { open: true, readOnly: true });
  const schema = detectFtsSchema(db);
  if (!schema) {
    db.close();
    throw new Error('El índice SQLite no contiene notes_fts/notes ni el esquema legacy neuronas_fts/neuronas');
  }

  let rows;
  if (schema === 'notes') {
    rows = db
      .prepare(`
        SELECT n.uid AS id, n.title, n.class, n.domain, n.word_count,
               round(bm25(notes_fts), 3) AS score
        FROM notes_fts
        JOIN notes n ON n.uid = notes_fts.uid
        WHERE notes_fts MATCH ?
        ORDER BY bm25(notes_fts)
        LIMIT ?
      `)
      .all(query, limit);
  } else {
    rows = db
      .prepare(`
        SELECT n.id, n.title, n.clase AS class, n.kind, n.word_count,
               round(bm25(neuronas_fts), 3) AS score
        FROM neuronas_fts
        JOIN neuronas n ON n.id = neuronas_fts.id
        WHERE neuronas_fts MATCH ?
        ORDER BY bm25(neuronas_fts)
        LIMIT ?
      `)
      .all(query, limit);
  }

  const elapsedMs = Number((performance.now() - t0).toFixed(2));
  db.close();
  return { query, schema, elapsedMs, count: rows.length, results: rows };
}

function walkMarkdown(rootDir, curDir = rootDir, acc = []) {
  if (!fs.existsSync(curDir)) return acc;
  for (const entry of fs.readdirSync(curDir, { withFileTypes: true })) {
    const full = path.join(curDir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name.startsWith('.') || entry.name === '00_Meta' || entry.name === '_pipeline') continue;
      walkMarkdown(rootDir, full, acc);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      acc.push(full);
    }
  }
  return acc;
}

export function buildNotesFtsIndex(sqlitePath, vaultDir) {
  fs.mkdirSync(path.dirname(sqlitePath), { recursive: true });
  if (fs.existsSync(sqlitePath)) fs.rmSync(sqlitePath, { force: true });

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
      tags_json TEXT NOT NULL,
      registro TEXT,
      subtipo TEXT
    );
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

  const insNote = db.prepare(`INSERT INTO notes VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const insFts = db.prepare(`INSERT INTO notes_fts VALUES (?,?,?,?,?,?)`);

  const files = walkMarkdown(vaultDir);
  db.exec('BEGIN');
  try {
    for (const abs of files) {
      const rel = path.relative(vaultDir, abs).replaceAll('\\', '/');
      const raw = fs.readFileSync(abs, 'utf8');
      const parsed = parseFlatFrontmatter(raw);
      const data = parsed.ok ? parsed.data : {};
      const body = parsed.ok ? parsed.body : raw;
      const title = String(data.title ?? path.basename(abs, '.md'));
      const uid = String(data.id ?? data.uid ?? rel);
      const cls = canonicalizeClass(data.class ?? 'source');
      const tags = Array.isArray(data.tags) ? data.tags : [];
      const wordCount = Number(data.word_count ?? body.split(/\s+/).filter(Boolean).length);
      insNote.run(
        uid,
        cls,
        title,
        String(data.domain ?? 'referencia_general'),
        String(data.status ?? 'inbox'),
        String(data.confidence ?? 'medium'),
        rel,
        String(data.created ?? '1970-01-01'),
        String(data.updated ?? '1970-01-01'),
        wordCount,
        String(data.source_sha256 ?? ''),
        JSON.stringify(tags),
        data.registro ? String(data.registro) : null,
        data.subtipo ? String(data.subtipo) : null,
      );
      insFts.run(uid, title, cls, String(data.domain ?? ''), tags.join(' '), body);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    db.close();
    throw err;
  }
  db.exec('PRAGMA optimize;');
  db.close();
  return { noteCount: files.length, sqlitePath };
}
