/**
 * Auditor determinista de bóveda — ontología v2.
 * YAML plano, tags cerrados, wikilinks, source_sha256 duplicado, MOCs stale, PII.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractTypedPredicates, extractWikilinkTarget, parseFlatFrontmatter } from './frontmatter.mjs';
import {
  CLASS_FOLDERS,
  FOLDER_CLASS,
  ONTOLOGY_CLASSES,
  REGISTRO_SET,
  TAG_REGEX,
  TYPED_PREDICATES,
  canonicalizeClass,
} from './ontology.mjs';
import { scanText } from '../../tools/vault-pipeline/privacy-scanner.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function walkMarkdownFiles(rootDir, curDir = rootDir, acc = []) {
  if (!fs.existsSync(curDir)) return acc;
  for (const entry of fs.readdirSync(curDir, { withFileTypes: true })) {
    const full = path.join(curDir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name.startsWith('.') || entry.name === '00_Meta' || entry.name === '_pipeline') continue;
      walkMarkdownFiles(rootDir, full, acc);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      acc.push(full);
    }
  }
  return acc;
}

function loadTaxonomy(vaultDir) {
  const vaultTags = path.join(vaultDir, '00_Meta', 'taxonomias', 'tags.json');
  const repoTags = path.join(__dirname, '../../schema/tags-v2.json');
  const fallbackV1 = path.join(__dirname, '../../tools/vault-pipeline/taxonomy/tags.json');
  const p = fs.existsSync(vaultTags) ? vaultTags : fs.existsSync(repoTags) ? repoTags : fallbackV1;
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function isAllowedFutureLink(target) {
  return target.startsWith('? ') || target.startsWith('Concepto Futuro — ');
}

function collectMocLinks(body) {
  const titles = new Set();
  const re = /\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/g;
  let m;
  while ((m = re.exec(body)) !== null) titles.add(m[1].trim().toLowerCase());
  return titles;
}

export function auditVault(vaultDir) {
  const t0 = performance.now();
  const errors = [];
  const warnings = [];
  const taxonomy = loadTaxonomy(vaultDir);
  const allowedTags = new Set(taxonomy.tags ?? []);
  const allowedDomains = new Set(taxonomy.domains ?? []);
  const maxTags = taxonomy.max_tags_per_note ?? 5;

  const mdFiles = walkMarkdownFiles(vaultDir);
  const basenameMap = new Map();
  const aliasMap = new Map();
  const shaMap = new Map();
  const parsedNotes = [];
  const classCounts = {};

  for (const absPath of mdFiles) {
    const relPath = path.relative(vaultDir, absPath).replaceAll('\\', '/');
    const basename = path.basename(absPath, '.md');
    const baseKey = basename.toLowerCase();

    if (basenameMap.has(baseKey)) {
      errors.push({
        file: relPath,
        code: 'DUPLICATE_FILENAME',
        msg: `Nombre de archivo duplicado con "${basenameMap.get(baseKey)}"`,
      });
    } else {
      basenameMap.set(baseKey, relPath);
    }

    const raw = fs.readFileSync(absPath, 'utf8');
    const parsed = parseFlatFrontmatter(raw);
    if (!parsed.ok) {
      errors.push({ file: relPath, code: 'YAML_PARSE', msg: parsed.error });
      continue;
    }

    const data = parsed.data;
    const cls = canonicalizeClass(data.class);
    data.class = cls;

    if (!ONTOLOGY_CLASSES.includes(cls)) {
      errors.push({ file: relPath, code: 'UNKNOWN_CLASS', msg: `class="${data.class}" fuera de ontología v2` });
    }

    const topFolder = relPath.split('/')[0];
    const expectedClass = FOLDER_CLASS[topFolder];
    if (expectedClass && cls !== expectedClass) {
      errors.push({
        file: relPath,
        code: 'FOLDER_CLASS_MISMATCH',
        msg: `Carpeta "${topFolder}" requiere class="${expectedClass}", encontrado "${cls}"`,
      });
    }

    if (data.schema_version !== undefined && Number(data.schema_version) !== 2) {
      warnings.push({
        file: relPath,
        code: 'LEGACY_SCHEMA',
        msg: `schema_version=${data.schema_version} (canónico: 2)`,
      });
    }

    for (const req of ['id', 'class', 'title', 'created', 'updated', 'tags', 'source_id', 'source_sha256']) {
      if (!(req in data) && !(req === 'id' && 'uid' in data)) {
        errors.push({ file: relPath, code: 'MISSING_FIELD', msg: `Falta campo obligatorio "${req}"` });
      }
    }

    if (data.registro && !REGISTRO_SET.has(String(data.registro))) {
      errors.push({ file: relPath, code: 'INVALID_REGISTRO', msg: `registro="${data.registro}" fuera de vocabulario` });
    }

    if (typeof data.created === 'string' && typeof data.updated === 'string' && data.created > data.updated) {
      errors.push({ file: relPath, code: 'DATE_ORDER', msg: `created (${data.created}) > updated (${data.updated})` });
    }

    if (typeof data.domain === 'string' && allowedDomains.size > 0 && !allowedDomains.has(data.domain)) {
      errors.push({ file: relPath, code: 'INVALID_DOMAIN', msg: `Dominio fuera de taxonomía: "${data.domain}"` });
    }

    if (Array.isArray(data.tags)) {
      if (data.tags.length > maxTags) {
        errors.push({ file: relPath, code: 'TOO_MANY_TAGS', msg: `Máximo ${maxTags} tags (${data.tags.length})` });
      }
      for (const tag of data.tags) {
        const t = String(tag);
        if (!TAG_REGEX.test(t) || (allowedTags.size > 0 && !allowedTags.has(t))) {
          errors.push({ file: relPath, code: 'INVALID_TAG', msg: `Tag fuera de vocabulario cerrado: "${t}"` });
        }
      }
    }

    if (typeof data.source_sha256 === 'string' && /^[a-f0-9]{64}$/.test(data.source_sha256)) {
      const prev = shaMap.get(data.source_sha256);
      if (prev) {
        errors.push({
          file: relPath,
          code: 'DUPLICATE_SOURCE_SHA256',
          msg: `source_sha256 duplicado con "${prev}"`,
        });
      } else {
        shaMap.set(data.source_sha256, relPath);
      }
    } else if (data.source_sha256) {
      errors.push({ file: relPath, code: 'INVALID_SHA256', msg: 'source_sha256 debe ser hex de 64 caracteres' });
    }

    if (Array.isArray(data.aliases)) {
      for (const alias of data.aliases) {
        const ak = String(alias).trim().toLowerCase();
        if (!ak) continue;
        if (aliasMap.has(ak) && aliasMap.get(ak) !== relPath) {
          errors.push({ file: relPath, code: 'ALIAS_COLLISION', msg: `Alias "${alias}" colisiona con "${aliasMap.get(ak)}"` });
        } else {
          aliasMap.set(ak, relPath);
        }
      }
    }

    const priv = scanText(raw);
    if (priv.hasSecrets) {
      errors.push({ file: relPath, code: 'UNREDACTED_SECRET', msg: `Secreto detectado: ${JSON.stringify(priv.counts)}` });
    } else if (priv.hasFindings) {
      warnings.push({ file: relPath, code: 'PII_NOTICE', msg: `PII detectada (revisar): ${JSON.stringify(priv.counts)}` });
    }

    classCounts[cls ?? 'unknown'] = (classCounts[cls ?? 'unknown'] ?? 0) + 1;
    parsedNotes.push({
      relPath,
      basename,
      baseKey,
      data,
      body: parsed.body,
      typed: extractTypedPredicates(data),
    });
  }

  let totalLinks = 0;
  let futureLinks = 0;
  let brokenLinks = 0;
  const titleSet = new Set(parsedNotes.map((n) => n.baseKey));

  for (const n of parsedNotes) {
    const targets = new Set();
    for (const key of TYPED_PREDICATES) {
      const list = n.data[key];
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        const tgt = extractWikilinkTarget(item);
        if (!tgt) {
          errors.push({ file: n.relPath, code: 'MALFORMED_LINK', msg: `Enlace mal formado en "${key}": ${item}` });
          continue;
        }
        targets.add(tgt);
      }
    }

    const bodyNoCode = n.body.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]+`/g, '').replace(/\\\[\\\[/g, '');
    const re = /\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/g;
    let m;
    while ((m = re.exec(bodyNoCode)) !== null) targets.add(m[1].trim());

    for (const tgt of targets) {
      totalLinks++;
      const tk = tgt.toLowerCase();
      if (basenameMap.has(tk) || aliasMap.has(tk) || titleSet.has(tk)) {
        continue;
      } else if (isAllowedFutureLink(tgt)) {
        futureLinks++;
      } else {
        brokenLinks++;
        errors.push({ file: n.relPath, code: 'BROKEN_LINK', msg: `Enlace roto: "[[${tgt}]]"` });
      }
    }
  }

  // MOCs stale: un MOC que no enlaza notas existentes de su dominio / clase
  const notesByDomain = new Map();
  for (const n of parsedNotes) {
    if (n.data.class === 'moc') continue;
    const d = String(n.data.domain ?? '');
    if (!notesByDomain.has(d)) notesByDomain.set(d, []);
    notesByDomain.get(d).push(n);
  }
  for (const n of parsedNotes) {
    if (n.data.class !== 'moc') continue;
    const linked = collectMocLinks(n.body);
    for (const pred of TYPED_PREDICATES) {
      for (const t of n.typed[pred] ?? []) linked.add(t.toLowerCase());
    }
    const domainNotes = notesByDomain.get(String(n.data.domain ?? '')) ?? [];
    const missing = domainNotes.filter((x) => !linked.has(x.baseKey) && !linked.has(String(x.data.title ?? '').toLowerCase()));
    if (domainNotes.length > 0 && missing.length === domainNotes.length) {
      warnings.push({
        file: n.relPath,
        code: 'STALE_MOC',
        msg: `MOC no enlaza ninguna nota vigente del dominio "${n.data.domain}"`,
      });
    } else if (missing.length > 0 && missing.length >= Math.ceil(domainNotes.length * 0.6)) {
      warnings.push({
        file: n.relPath,
        code: 'STALE_MOC',
        msg: `MOC omite ${missing.length}/${domainNotes.length} notas del dominio "${n.data.domain}"`,
      });
    }
  }

  const indicePath = path.join(vaultDir, '00_Meta', 'index', 'indice.json');
  if (fs.existsSync(indicePath)) {
    try {
      const indice = JSON.parse(fs.readFileSync(indicePath, 'utf8'));
      const indexed = new Set((indice.nodes ?? []).map((n) => String(n.id)));
      for (const n of parsedNotes) {
        const id = String(n.data.id ?? n.data.uid ?? '');
        if (id && indexed.size > 0 && !indexed.has(id) && !indexed.has(n.relPath)) {
          warnings.push({ file: n.relPath, code: 'STALE_INDEX', msg: `Nota ausente de indice.json (${id})` });
        }
      }
    } catch {
      errors.push({ file: '00_Meta/index/indice.json', code: 'INDEX_PARSE', msg: 'indice.json inválido' });
    }
  }

  const elapsedMs = Number((performance.now() - t0).toFixed(1));
  return {
    vaultDir,
    elapsedMs,
    ok: errors.length === 0,
    schema: 'ontology-v2',
    totalNotes: parsedNotes.length,
    classCounts,
    expectedFolders: CLASS_FOLDERS,
    links: { totalLinks, futureLinks, brokenLinks },
    errorCount: errors.length,
    warningCount: warnings.length,
    errors,
    warnings,
  };
}

export function renderAuditMarkdown(report) {
  const lines = [
    `# Auditoría de bóveda (ontología v2)`,
    '',
    `- Resultado: **${report.ok ? 'OK' : 'FALLÓ'}**`,
    `- Notas: ${report.totalNotes}`,
    `- Errores: ${report.errorCount}`,
    `- Avisos: ${report.warningCount}`,
    `- Tiempo: ${report.elapsedMs} ms`,
    '',
    '## Clases',
    '',
  ];
  for (const [cls, n] of Object.entries(report.classCounts)) {
    lines.push(`- \`${cls}\`: ${n}`);
  }
  lines.push('', '## Errores', '');
  if (report.errors.length === 0) lines.push('_Ninguno_');
  for (const e of report.errors) lines.push(`- \`${e.code}\` · ${e.file}: ${e.msg}`);
  lines.push('', '## Avisos', '');
  if (report.warnings.length === 0) lines.push('_Ninguno_');
  for (const w of report.warnings) lines.push(`- \`${w.code}\` · ${w.file}: ${w.msg}`);
  lines.push('');
  return lines.join('\n');
}
