#!/usr/bin/env node
/**
 * Compatibilidad: el auditor canónico vive en `scripts/audit-vault.mjs` (ontología v2).
 * Este módulo reexporta el parser plano y `auditVault` para el pipeline existente.
 */

import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { auditVault as auditVaultV2, renderAuditMarkdown } from '../../scripts/lib/audit.mjs';
import { parseFlatFrontmatter } from '../../scripts/lib/frontmatter.mjs';

export { parseFlatFrontmatter };
export { renderAuditMarkdown };

export function auditVault(vaultDir) {
  return auditVaultV2(vaultDir);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  let vaultDir = '';
  for (let i = 2; i < process.argv.length; i++) {
    if (process.argv[i] === '--vault') vaultDir = process.argv[++i] ?? '';
  }
  if (!vaultDir) {
    console.error('Uso: node tools/vault-pipeline/audit-vault.mjs --vault "<ruta_boveda>"');
    process.exit(1);
  }
  const report = auditVault(vaultDir);
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}
