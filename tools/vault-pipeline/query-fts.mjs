#!/usr/bin/env node
/**
 * Consulta en milisegundos sobre `search-index.sqlite` (FTS5).
 * Uso: node tools/vault-pipeline/query-fts.mjs --db "<path/search-index.sqlite>" --q "termino" [--limit 10]
 */

import process from 'node:process';
import { DatabaseSync } from 'node:sqlite';

let dbPath = '';
let query = '';
let limit = 10;

for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === '--db') dbPath = process.argv[++i] ?? '';
  else if (process.argv[i] === '--q') query = process.argv[++i] ?? '';
  else if (process.argv[i] === '--limit') limit = Number(process.argv[++i] ?? 10);
}

if (!dbPath || !query) {
  console.error('Uso: node query-fts.mjs --db <search-index.sqlite> --q "<consulta>" [--limit 10]');
  process.exit(1);
}

const t0 = performance.now();
const db = new DatabaseSync(dbPath, { open: true, readOnly: true });
const rows = db
  .prepare(`
    SELECT n.id, n.title, n.clase, n.kind, n.word_count,
           round(bm25(neuronas_fts), 3) AS score
    FROM neuronas_fts
    JOIN neuronas n ON n.id = neuronas_fts.id
    WHERE neuronas_fts MATCH ?
    ORDER BY bm25(neuronas_fts)
    LIMIT ?
  `)
  .all(query, limit);
const elapsedMs = (performance.now() - t0).toFixed(2);
db.close();

console.log(JSON.stringify({ query, elapsedMs: Number(elapsedMs), count: rows.length, results: rows }, null, 2));
