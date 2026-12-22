/**
 * Manifiesto de ingesta idempotente (`source_id` + `sha256`).
 * Evita duplicados y protege notas que el usuario haya editado manualmente en Obsidian.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function sha256Hex(content) {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

export function loadManifest(manifestPath) {
  if (!fs.existsSync(manifestPath)) {
    return {
      schemaVersion: 'manifest.v1',
      updatedAt: new Date().toISOString(),
      entries: {},
    };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (parsed && typeof parsed === 'object' && parsed.entries) {
      return parsed;
    }
  } catch {
    // Reconstruir si el manifiesto estaba corrupto
  }
  return {
    schemaVersion: 'manifest.v1',
    updatedAt: new Date().toISOString(),
    entries: {},
  };
}

export function saveManifest(manifestPath, manifest) {
  manifest.updatedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
}

/**
 * Escribe una nota en la bóveda respetando idempotencia y ediciones manuales.
 * Retorna: `'created' | 'updated' | 'unchanged' | 'preserved-manual-edit'`
 */
export function writeIdempotentNote({
  manifest,
  sourceId,
  sourceHash,
  vaultDir,
  relPath,
  content,
  mtimeSec,
  forceOverwrite = false,
}) {
  const absPath = path.join(vaultDir, relPath);
  const nextWrittenHash = sha256Hex(content);
  const prev = manifest.entries[sourceId];

  if (prev && prev.relPath === relPath && fs.existsSync(absPath)) {
    const diskContent = fs.readFileSync(absPath, 'utf8');
    const diskHash = sha256Hex(diskContent);

    if (!forceOverwrite && diskHash !== prev.writtenHash) {
      return 'preserved-manual-edit';
    }
    if (prev.sourceHash === sourceHash && diskHash === nextWrittenHash) {
      return 'unchanged';
    }
  }

  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, content, 'utf8');

  if (typeof mtimeSec === 'number' && Number.isFinite(mtimeSec) && mtimeSec > 0) {
    const dt = new Date(mtimeSec * 1000);
    try {
      fs.utimesSync(absPath, dt, dt);
    } catch {
      // Ignorar si el filesystem rechaza utimes
    }
  }

  const status = prev ? 'updated' : 'created';
  manifest.entries[sourceId] = {
    sourceHash,
    relPath,
    writtenHash: nextWrittenHash,
    updatedAt: new Date().toISOString(),
  };
  return status;
}
