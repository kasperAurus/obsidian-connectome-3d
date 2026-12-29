#!/usr/bin/env node
/**
 * Consulta FTS5 sobre `notes_fts` / `notes` (esquema canónico).
 * Acepta también el esquema legacy `neuronas_fts` / `neuronas` si el índice aún no se migró.
 *
 * Uso: node scripts/query-fts.mjs --db "<path/vault_fts.sqlite>" --q "termino" [--limit 10]
 */

import process from 'node:process';
import { queryFts } from './lib/fts.mjs';

let dbPath = '';
let query = '';
let limit = 10;

for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === '--db') dbPath = process.argv[++i] ?? '';
  else if (process.argv[i] === '--q') query = process.argv[++i] ?? '';
  else if (process.argv[i] === '--limit') limit = Number(process.argv[++i] ?? 10);
}

if (!dbPath || !query) {
  console.error('Uso: node scripts/query-fts.mjs --db <vault_fts.sqlite> --q "<consulta>" [--limit 10]');
  process.exit(1);
}

try {
  const result = queryFts(dbPath, query, limit);
  console.log(JSON.stringify(result, null, 2));
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
