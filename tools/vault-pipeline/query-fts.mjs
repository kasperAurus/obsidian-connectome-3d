#!/usr/bin/env node
/**
 * Consulta en milisegundos sobre `00_Meta/index/vault_fts.sqlite` (FTS5).
 * Uso:
 *   node tools/vault-pipeline/query-fts.mjs --db "<vault>/00_Meta/index/vault_fts.sqlite" --q "termino" [--class personal_note] [--domain neurociencia_cognicion] [--limit 10]
 */

import process from 'node:process';
import { DatabaseSync } from 'node:sqlite';

let dbPath = '';
let query = '';
let clsFilter = '';
let domainFilter = '';
let limit = 10;

for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === '--db') dbPath = process.argv[++i] ?? '';
  else if (process.argv[i] === '--q') query = process.argv[++i] ?? '';
  else if (process.argv[i] === '--class') clsFilter = process.argv[++i] ?? '';
  else if (process.argv[i] === '--domain') domainFilter = process.argv[++i] ?? '';
  else if (process.argv[i] === '--limit') limit = Number(process.argv[++i] ?? 10);
}

if (!dbPath || !query) {
  console.error('Uso: node query-fts.mjs --db <vault_fts.sqlite> --q "<consulta>" [--class <clase>] [--domain <dominio>] [--limit 10]');
  process.exit(1);
}

const t0 = performance.now();
const db = new DatabaseSync(dbPath, { open: true, readOnly: true });

const conditions = ['notes_fts MATCH ?'];
const params = [query];
if (clsFilter) {
  conditions.push('n.class = ?');
  params.push(clsFilter);
}
if (domainFilter) {
  conditions.push('n.domain = ?');
  params.push(domainFilter);
}
params.push(limit);

const rows = db
  .prepare(`
    SELECT n.uid, n.title, n.class, n.domain, n.created, n.word_count, n.rel_path,
           round(bm25(notes_fts), 3) AS score
    FROM notes_fts
    JOIN notes n ON n.uid = notes_fts.uid
    WHERE ${conditions.join(' AND ')}
    ORDER BY bm25(notes_fts)
    LIMIT ?
  `)
  .all(...params);

const elapsedMs = Number((performance.now() - t0).toFixed(2));
db.close();

console.log(JSON.stringify({ query, class: clsFilter || null, domain: domainFilter || null, elapsedMs, count: rows.length, results: rows }, null, 2));
