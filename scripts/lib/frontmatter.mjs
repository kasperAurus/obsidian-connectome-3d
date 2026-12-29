/**
 * Parser estricto de YAML plano (ontología v2).
 * Prohíbe objetos anidados. Extrae los 8 predicados tipados.
 */

import { TYPED_PREDICATES, canonicalizeClass } from './ontology.mjs';

export function unquoteYamlScalar(raw) {
  const s = String(raw ?? '').trim();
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

export function parseFlatFrontmatter(content) {
  const match = String(content ?? '').match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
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

    const listMatch = rawLine.match(/^\s+-\s+(.*)$/);
    if (listMatch) {
      if (!currentListKey) {
        return { ok: false, error: `Elemento de lista sin clave padre en línea ${i + 1}`, data: null, body };
      }
      const itemText = listMatch[1].trim();
      if (!itemText.startsWith('"') && !itemText.startsWith("'") && /^[a-zA-Z0-9_-]+:\s+/.test(itemText)) {
        return { ok: false, error: `YAML anidado prohibido en lista "${currentListKey}" línea ${i + 1}`, data: null, body };
      }
      data[currentListKey].push(unquoteYamlScalar(itemText));
      continue;
    }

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

  if (typeof data.class === 'string') data.class = canonicalizeClass(data.class);
  if (!data.id && typeof data.uid === 'string') data.id = data.uid;

  return { ok: true, error: null, data, body };
}

export function extractWikilinkTarget(rawLink) {
  const m = String(rawLink).match(/^\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]$/);
  return m ? m[1].trim() : null;
}

export function extractTypedPredicates(data) {
  const out = {};
  for (const pred of TYPED_PREDICATES) {
    const raw = data?.[pred];
    const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
    out[pred] = list
      .map((item) => extractWikilinkTarget(item) ?? String(item).replace(/^\[\[|\]\]$/g, '').trim())
      .filter(Boolean);
  }
  return out;
}

export function serializeFlatFrontmatter(data) {
  const lines = ['---'];
  for (const [key, value] of Object.entries(data)) {
    if (Array.isArray(value)) {
      if (value.length === 0) {
        lines.push(`${key}: []`);
      } else {
        lines.push(`${key}:`);
        for (const item of value) {
          const s = String(item);
          lines.push(`  - ${needsQuotes(s) ? JSON.stringify(s) : s}`);
        }
      }
    } else if (typeof value === 'boolean' || typeof value === 'number') {
      lines.push(`${key}: ${value}`);
    } else if (value === null || value === undefined) {
      lines.push(`${key}: null`);
    } else {
      const s = String(value);
      lines.push(`${key}: ${needsQuotes(s) ? JSON.stringify(s) : s}`);
    }
  }
  lines.push('---', '');
  return lines.join('\n');
}

function needsQuotes(s) {
  return /[:#\[\]{},&*?]|^\s|\s$/.test(s) || s === '' || /^(true|false|null|~)$/.test(s);
}
