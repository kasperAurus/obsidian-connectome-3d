#!/usr/bin/env node
/**
 * Fase B — Auditor / Linter determinista de bóveda Obsidian (cero LLM, < 2s).
 *
 * Valida:
 *  1. YAML 100% plano (sin objetos anidados) y contrato JSON Schema por clase (`00_Meta/schemas/<class>.v1.json`)
 *  2. Fechas válidas (`created <= updated`) y correspondencia carpeta <-> clase
 *  3. Taxonomía cerrada (`00_Meta/taxonomias/tags.json`: domain, tags <= 5, snake_case, <= 2 niveles)
 *  4. Unicidad global de nombres de archivo y colisiones de aliases
 *  5. Integridad de wikilinks y `sources` (diferenciando conceptos futuros `[[? ...]]` permitidos)
 *  6. Tasa de huérfanas, dead-ends y escáner determinista de secretos (cero secretos sin redactar)
 *
 * Uso: node tools/vault-pipeline/audit-vault.mjs --vault "<ruta_boveda>" [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { scanText } from './privacy-scanner.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const FOLDER_CLASS_MAP = {
  '10_MOCs': 'moc',
  '20_Conceptos': 'concept',
  '30_Entidades': 'entity',
  '40_Proyectos': 'project',
  '50_Sintesis': 'synthesis',
  '60_Escritos': 'personal_note',
  '90_Fuentes': 'source_chat',
};

const RELATION_KEYS = new Set([
  'parent', 'concepts', 'entities', 'project', 'related', 'sources', 'continues', 'contradicts',
]);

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

function unquoteYamlScalar(raw) {
  const s = raw.trim();
  if (s === '[]') return [];
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === 'null' || s === '~') return null;
  if (/^-?\d+$/.test(s)) return Number.parseInt(s, 10);
  if (/^-?\d+\.\d+$/.test(s)) return Number.parseFloat(s);
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    const inner = s.slice(1, -1);
    return s.startsWith('"') ? inner.replace(/\\"/g, '"').replace(/\\\\/g, '\\') : inner;
  }
  if (s.startsWith('[') && s.endsWith(']')) {
    const body = s.slice(1, -1).trim();
    if (!body) return [];
    // Parsear lista inline simple de strings comillados o escalares
    const items = [];
    let cur = '';
    let inQ = false;
    let qChar = '';
    for (let i = 0; i < body.length; i++) {
      const ch = body[i];
      if (inQ) {
        if (ch === '\\' && i + 1 < body.length) {
          cur += body[++i];
        } else if (ch === qChar) {
          inQ = false;
          cur += ch;
        } else {
          cur += ch;
        }
      } else if (ch === '"' || ch === "'") {
        inQ = true;
        qChar = ch;
        cur += ch;
      } else if (ch === ',') {
        items.push(unquoteYamlScalar(cur));
        cur = '';
      } else {
        cur += ch;
      }
    }
    if (cur.trim()) items.push(unquoteYamlScalar(cur));
    return items;
  }
  return s;
}

/**
 * Parser estricto de YAML plano: detecta y reporta cualquier objeto anidado.
 */
export function parseFlatFrontmatter(content) {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) {
    return { ok: false, error: 'Falta bloque YAML frontmatter (--- ... ---)', data: null, body: content };
  }

  const yamlText = match[1];
  const body = content.slice(match[0].length);
  const lines = yamlText.split(/\r?\n/);
  const data = {};
  let currentListKey = null;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    if (!rawLine.trim() || rawLine.trim().startsWith('#')) continue;

    // Elemento de lista: "  - valor"
    const listMatch = rawLine.match(/^\s+-\s+(.*)$/);
    if (listMatch) {
      if (!currentListKey) {
        return { ok: false, error: `Elemento de lista sin clave padre en línea ${i + 1}`, data: null, body };
      }
      const itemText = listMatch[1].trim();
      // Prohibir objetos anidados dentro de listas (ej: "- key: val")
      if (!itemText.startsWith('"') && !itemText.startsWith("'") && /^[a-zA-Z0-9_-]+:\s+/.test(itemText)) {
        return { ok: false, error: `YAML anidado prohibido en lista "${currentListKey}" línea ${i + 1}`, data: null, body };
      }
      data[currentListKey].push(unquoteYamlScalar(itemText));
      continue;
    }

    // Prohibir claves indentadas (objetos anidados)
    if (/^\s+/.test(rawLine)) {
      return { ok: false, error: `Objeto YAML anidado prohibido en línea ${i + 1}: "${rawLine.trim()}"`, data: null, body };
    }

    const kvMatch = rawLine.match(/^([a-zA-Z0-9_]+):(?:\s*(.*))?$/);
    if (!kvMatch) {
      return { ok: false, error: `Línea YAML inválida ${i + 1}: "${rawLine}"`, data: null, body };
    }

    const key = kvMatch[1];
    const rest = (kvMatch[2] ?? '').trim();
    if (rest === '') {
      data[key] = [];
      currentListKey = key;
    } else {
      data[key] = unquoteYamlScalar(rest);
      currentListKey = null;
    }
  }

  return { ok: true, error: null, data, body };
}

function validateAgainstSchema(data, schema, relPath, errors) {
  if (schema.required) {
    for (const req of schema.required) {
      if (!(req in data)) {
        errors.push({ file: relPath, code: 'MISSING_FIELD', msg: `Falta campo obligatorio "${req}"` });
      }
    }
  }

  const props = schema.properties ?? {};
  for (const [k, v] of Object.entries(data)) {
    const spec = props[k];
    if (!spec) {
      if (schema.additionalProperties === false) {
        errors.push({ file: relPath, code: 'UNKNOWN_FIELD', msg: `Campo no permitido por esquema: "${k}"` });
      }
      continue;
    }
    validateValue(k, v, spec, relPath, errors);
  }
}

function validateValue(key, val, spec, relPath, errors) {
  if ('const' in spec && val !== spec.const) {
    errors.push({ file: relPath, code: 'CONST_MISMATCH', msg: `"${key}" debe ser ${JSON.stringify(spec.const)}, recibido ${JSON.stringify(val)}` });
    return;
  }
  if (spec.enum && !spec.enum.includes(val)) {
    errors.push({ file: relPath, code: 'ENUM_INVALID', msg: `"${key}"="${val}" fuera de enum [${spec.enum.join(', ')}]` });
    return;
  }
  if (spec.type === 'string') {
    if (typeof val !== 'string') {
      errors.push({ file: relPath, code: 'TYPE_ERROR', msg: `"${key}" debe ser string` });
      return;
    }
    if (spec.minLength && val.length < spec.minLength) {
      errors.push({ file: relPath, code: 'MIN_LEN', msg: `"${key}" demasiado corto` });
    }
    if (spec.pattern && !(new RegExp(spec.pattern)).test(val)) {
      errors.push({ file: relPath, code: 'PATTERN_ERROR', msg: `"${key}"="${val}" no cumple patrón ${spec.pattern}` });
    }
  } else if (spec.type === 'integer') {
    if (typeof val !== 'number' || !Number.isInteger(val)) {
      errors.push({ file: relPath, code: 'TYPE_ERROR', msg: `"${key}" debe ser integer` });
      return;
    }
    if (spec.minimum !== undefined && val < spec.minimum) {
      errors.push({ file: relPath, code: 'MIN_VALUE', msg: `"${key}" < ${spec.minimum}` });
    }
  } else if (spec.type === 'boolean') {
    if (typeof val !== 'boolean') {
      errors.push({ file: relPath, code: 'TYPE_ERROR', msg: `"${key}" debe ser boolean` });
    }
  } else if (spec.type === 'array') {
    if (!Array.isArray(val)) {
      errors.push({ file: relPath, code: 'TYPE_ERROR', msg: `"${key}" debe ser array` });
      return;
    }
    if (spec.minItems !== undefined && val.length < spec.minItems) {
      errors.push({ file: relPath, code: 'MIN_ITEMS', msg: `"${key}" requiere al menos ${spec.minItems} elemento(s)` });
    }
    if (spec.maxItems !== undefined && val.length > spec.maxItems) {
      errors.push({ file: relPath, code: 'MAX_ITEMS', msg: `"${key}" supera máximo de ${spec.maxItems} elementos (${val.length})` });
    }
    if (spec.items) {
      for (let i = 0; i < val.length; i++) {
        validateValue(`${key}[${i}]`, val[i], spec.items, relPath, errors);
      }
    }
  }
}

function extractWikilinkTarget(rawLink) {
  const m = String(rawLink).match(/^\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]$/);
  return m ? m[1].trim() : null;
}

function isAllowedFutureLink(target) {
  return target.startsWith('? ') || target.startsWith('Concepto Futuro — ');
}

export function auditVault(vaultDir) {
  const t0 = performance.now();
  const errors = [];
  const warnings = [];

  // Cargar taxonomía cerrada (preferir 00_Meta/taxonomias/tags.json de la bóveda; fallback al repo)
  const vaultTagsPath = path.join(vaultDir, '00_Meta', 'taxonomias', 'tags.json');
  const repoTagsPath = path.join(__dirname, 'taxonomy', 'tags.json');
  const taxonomy = JSON.parse(fs.readFileSync(fs.existsSync(vaultTagsPath) ? vaultTagsPath : repoTagsPath, 'utf8'));
  const allowedDomains = new Set(taxonomy.domains);
  const allowedTags = new Set(taxonomy.tags);

  // Cargar JSON Schemas por clase
  const schemas = new Map();
  const vaultSchemaDir = path.join(vaultDir, '00_Meta', 'schemas');
  const repoSchemaDir = path.join(__dirname, 'schemas');
  for (const cls of taxonomy.classes) {
    const vp = path.join(vaultSchemaDir, `${cls}.v1.json`);
    const rp = path.join(repoSchemaDir, `${cls}.v1.json`);
    if (fs.existsSync(vp)) schemas.set(cls, JSON.parse(fs.readFileSync(vp, 'utf8')));
    else if (fs.existsSync(rp)) schemas.set(cls, JSON.parse(fs.readFileSync(rp, 'utf8')));
  }

  const mdFiles = walkMarkdownFiles(vaultDir);
  const basenameMap = new Map(); // lower(basename) -> relPath
  const aliasMap = new Map(); // lower(alias) -> relPath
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
    const topFolder = relPath.split('/')[0];
    const expectedClass = FOLDER_CLASS_MAP[topFolder];
    if (expectedClass && data.class !== expectedClass) {
      errors.push({
        file: relPath,
        code: 'FOLDER_CLASS_MISMATCH',
        msg: `Carpeta "${topFolder}" requiere class="${expectedClass}", encontrado "${data.class}"`,
      });
    }

    const schema = schemas.get(data.class);
    if (!schema) {
      errors.push({ file: relPath, code: 'UNKNOWN_CLASS', msg: `Sin esquema para class="${data.class}"` });
    } else {
      validateAgainstSchema(data, schema, relPath, errors);
    }

    classCounts[data.class ?? 'unknown'] = (classCounts[data.class ?? 'unknown'] ?? 0) + 1;

    // Validar fechas (created <= updated)
    if (typeof data.created === 'string' && typeof data.updated === 'string') {
      if (data.created > data.updated) {
        errors.push({
          file: relPath,
          code: 'DATE_ORDER',
          msg: `created (${data.created}) > updated (${data.updated})`,
        });
      }
    }

    // Validar dominio y tags cerrados
    if (typeof data.domain === 'string' && !allowedDomains.has(data.domain)) {
      errors.push({ file: relPath, code: 'INVALID_DOMAIN', msg: `Dominio fuera de taxonomía: "${data.domain}"` });
    }
    if (Array.isArray(data.tags)) {
      if (data.tags.length > (taxonomy.max_tags_per_note ?? 5)) {
        errors.push({ file: relPath, code: 'TOO_MANY_TAGS', msg: `Máximo ${taxonomy.max_tags_per_note} tags permitidos (${data.tags.length})` });
      }
      for (const tag of data.tags) {
        if (!allowedTags.has(tag)) {
          errors.push({ file: relPath, code: 'INVALID_TAG', msg: `Tag fuera de vocabulario cerrado: "${tag}"` });
        }
      }
    }

    // Colisiones de aliases
    if (Array.isArray(data.aliases)) {
      for (const alias of data.aliases) {
        const ak = String(alias).trim().toLowerCase();
        if (!ak) continue;
        if (aliasMap.has(ak) && aliasMap.get(ak) !== relPath) {
          errors.push({
            file: relPath,
            code: 'ALIAS_COLLISION',
            msg: `Alias "${alias}" colisiona con "${aliasMap.get(ak)}"`,
          });
        } else {
          aliasMap.set(ak, relPath);
        }
      }
    }

    // Privacidad: secretos sin redactar = error bloqueante
    const priv = scanText(raw);
    if (priv.hasSecrets) {
      errors.push({
        file: relPath,
        code: 'UNREDACTED_SECRET',
        msg: `Secreto detectado sin redactar: ${JSON.stringify(priv.counts)}`,
      });
    } else if (priv.hasFindings) {
      warnings.push({
        file: relPath,
        code: 'PII_NOTICE',
        msg: `PII detectada (revisar): ${JSON.stringify(priv.counts)}`,
      });
    }

    parsedNotes.push({ relPath, basename, baseKey, data, body: parsed.body });
  }

  // Segunda pasada: integridad de enlaces, sources, huérfanas y dead-ends
  const outDegree = new Map();
  const inDegree = new Map();
  for (const n of parsedNotes) {
    outDegree.set(n.baseKey, 0);
    inDegree.set(n.baseKey, 0);
  }

  let totalLinks = 0;
  let futureLinks = 0;
  let brokenLinks = 0;

  for (const n of parsedNotes) {
    const targets = new Set();

    // Enlaces en predicados YAML
    for (const key of RELATION_KEYS) {
      const list = n.data[key];
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        const tgt = extractWikilinkTarget(item);
        if (!tgt) {
          errors.push({ file: n.relPath, code: 'MALFORMED_LINK', msg: `Enlace mal formado en "${key}": ${item}` });
          continue;
        }
        targets.add(tgt);
        const tk = tgt.toLowerCase();
        if (key === 'sources' && !basenameMap.has(tk)) {
          errors.push({ file: n.relPath, code: 'BROKEN_SOURCE', msg: `Fuente inexistente en sources: "[[${tgt}]]"` });
        }
      }
    }

    // Enlaces en cuerpo Markdown (omitiendo bloques de código fenced, código inline `...` y \[\[ escapados)
    const bodyNoCode = n.body
      .replace(/```[\s\S]*?```/g, '')
      .replace(/`[^`\n]+`/g, '')
      .replace(/\\\[\\\[/g, '');
    const re = /\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/g;
    let m;
    while ((m = re.exec(bodyNoCode)) !== null) {
      targets.add(m[1].trim());
    }

    for (const tgt of targets) {
      totalLinks++;
      const tk = tgt.toLowerCase();
      if (basenameMap.has(tk) || aliasMap.has(tk)) {
        const resolvedKey = basenameMap.has(tk)
          ? tk
          : path.basename(aliasMap.get(tk), '.md').toLowerCase();
        if (resolvedKey !== n.baseKey) {
          outDegree.set(n.baseKey, (outDegree.get(n.baseKey) ?? 0) + 1);
          inDegree.set(resolvedKey, (inDegree.get(resolvedKey) ?? 0) + 1);
        }
      } else if (isAllowedFutureLink(tgt)) {
        futureLinks++;
      } else {
        brokenLinks++;
        errors.push({ file: n.relPath, code: 'BROKEN_LINK', msg: `Enlace roto: "[[${tgt}]]"` });
      }
    }
  }

  let orphans = 0;
  let deadEnds = 0;
  for (const n of parsedNotes) {
    const outD = outDegree.get(n.baseKey) ?? 0;
    const inD = inDegree.get(n.baseKey) ?? 0;
    if (outD === 0 && inD === 0) orphans++;
    if (outD === 0) deadEnds++;
  }

  const totalNotes = parsedNotes.length;
  const elapsedMs = Number((performance.now() - t0).toFixed(1));
  const report = {
    vaultDir,
    elapsedMs,
    ok: errors.length === 0,
    totalNotes,
    classCounts,
    links: {
      totalLinks,
      futureLinks,
      brokenLinks,
      orphanCount: orphans,
      orphanRatePct: totalNotes > 0 ? Number(((orphans / totalNotes) * 100).toFixed(2)) : 0,
      deadEndCount: deadEnds,
      deadEndRatePct: totalNotes > 0 ? Number(((deadEnds / totalNotes) * 100).toFixed(2)) : 0,
    },
    errorCount: errors.length,
    warningCount: warnings.length,
    errors: errors.slice(0, 60),
    warnings: warnings.slice(0, 20),
  };

  return report;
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
