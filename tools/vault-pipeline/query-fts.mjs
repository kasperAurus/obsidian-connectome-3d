#!/usr/bin/env node
/**
 * Consulta FTS5. Delega al CLI canónico (`scripts/query-fts.mjs`),
 * que lee `notes_fts`/`notes` y acepta el esquema legacy `neuronas`.
 *
 * Uso: node tools/vault-pipeline/query-fts.mjs --db "<path>" --q "termino" [--limit 10]
 */

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../scripts/query-fts.mjs');
const result = spawnSync(process.execPath, [script, ...process.argv.slice(2)], { stdio: 'inherit' });
process.exit(result.status ?? 1);
