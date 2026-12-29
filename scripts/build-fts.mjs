#!/usr/bin/env node
/**
 * Construye `vault_fts.sqlite` con tablas `notes` + `notes_fts` desde una bóveda Markdown.
 * Uso: node scripts/build-fts.mjs --vault <dir> --db <sqlite>
 */

import path from 'node:path';
import process from 'node:process';
import { buildNotesFtsIndex } from './lib/fts.mjs';

let vaultDir = '';
let dbPath = '';
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === '--vault') vaultDir = process.argv[++i] ?? '';
  else if (process.argv[i] === '--db') dbPath = process.argv[++i] ?? '';
}
if (!vaultDir) {
  console.error('Uso: node scripts/build-fts.mjs --vault <dir> [--db <sqlite>]');
  process.exit(1);
}
if (!dbPath) dbPath = path.join(vaultDir, '00_Meta', 'index', 'vault_fts.sqlite');
const result = buildNotesFtsIndex(dbPath, vaultDir);
console.log(JSON.stringify(result, null, 2));
