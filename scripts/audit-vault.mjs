#!/usr/bin/env node
/**
 * Auditor estricto de bóveda (ontología v2).
 * Uso: node scripts/audit-vault.mjs --vault "<ruta>" [--json] [--md <salida.md>]
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { auditVault, renderAuditMarkdown } from './lib/audit.mjs';

export { auditVault, renderAuditMarkdown } from './lib/audit.mjs';
export { parseFlatFrontmatter } from './lib/frontmatter.mjs';

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  let vaultDir = '';
  let jsonOnly = false;
  let mdOut = '';
  for (let i = 2; i < process.argv.length; i++) {
    if (process.argv[i] === '--vault') vaultDir = process.argv[++i] ?? '';
    else if (process.argv[i] === '--json') jsonOnly = true;
    else if (process.argv[i] === '--md') mdOut = process.argv[++i] ?? '';
  }
  if (!vaultDir) {
    console.error('Uso: node scripts/audit-vault.mjs --vault "<ruta_boveda>" [--json] [--md reporte.md]');
    process.exit(1);
  }
  const report = auditVault(vaultDir);
  const md = renderAuditMarkdown(report);
  if (mdOut) fs.writeFileSync(mdOut, md, 'utf8');
  if (jsonOnly) console.log(JSON.stringify(report, null, 2));
  else {
    console.log(JSON.stringify(report, null, 2));
    console.log('\n' + md);
  }
  process.exit(report.ok ? 0 : 1);
}
