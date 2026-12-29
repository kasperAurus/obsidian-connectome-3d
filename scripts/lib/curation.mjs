/**
 * Curación determinista de conceptos y aliases.
 * Nunca colapsa productos distintos (YouTube≠Spotify, Gemini≠Antigravity, Cursor≠VS Code).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function loadAliasCatalog(catalogPath) {
  const p = catalogPath ?? path.join(__dirname, '../../schema/aliases-v2.json');
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

export function normalizeAscii(raw) {
  return String(raw ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function buildAliasIndex(catalog) {
  const aliasToCanonical = new Map();
  const canonicals = new Set();
  for (const ent of catalog.entities ?? []) {
    canonicals.add(ent.canonical);
    aliasToCanonical.set(normalizeAscii(ent.canonical), ent.canonical);
    for (const alias of ent.aliases ?? []) {
      aliasToCanonical.set(normalizeAscii(alias), ent.canonical);
    }
  }
  return { aliasToCanonical, canonicals, catalog };
}

export function resolveAlias(term, index) {
  const key = normalizeAscii(term).trim();
  return index.aliasToCanonical.get(key) ?? null;
}

export function assertNeverMerge(catalog) {
  const index = buildAliasIndex(catalog);
  const violations = [];
  for (const pair of catalog.never_merge ?? []) {
    const [a, b] = pair;
    const ra = resolveAlias(a, index) ?? a;
    const rb = resolveAlias(b, index) ?? b;
    if (normalizeAscii(ra) === normalizeAscii(rb)) {
      violations.push({ a, b, collapsedTo: ra });
    }
  }
  return violations;
}

export function isNoisyTerm(term, catalog) {
  const n = normalizeAscii(term).trim();
  if (!n || n.length < 3) return true;
  if ((catalog.noisy_unigrams ?? []).includes(n)) return true;
  if ((catalog.noisy_ngrams ?? []).includes(n)) return true;
  if (/^(de|la|el|los|las|un|una|the|and|for)$/.test(n)) return true;
  return false;
}

/**
 * Extrae menciones de entidades canónicas y candidatos de concepto.
 * Filtra n-gramas conversacionales ruidosos.
 */
export function curateConcepts(text, catalog = loadAliasCatalog()) {
  const index = buildAliasIndex(catalog);
  const norm = normalizeAscii(text);
  const entities = [];
  const seenEnt = new Set();

  const sortedAliases = Array.from(index.aliasToCanonical.entries()).sort((a, b) => b[0].length - a[0].length);
  for (const [alias, canonical] of sortedAliases) {
    if (alias.length < 3) continue;
    const re = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(alias)}(?:$|[^a-z0-9])`);
    if (re.test(norm) && !seenEnt.has(canonical)) {
      seenEnt.add(canonical);
      entities.push(canonical);
    }
  }

  const tokens = norm.match(/[a-z][a-z0-9_-]{2,26}/g) ?? [];
  const candidates = [];
  const seenCand = new Set();
  for (let i = 0; i < tokens.length; i++) {
    const uni = tokens[i];
    if (!isNoisyTerm(uni, catalog) && !index.aliasToCanonical.has(uni) && !seenCand.has(uni)) {
      seenCand.add(uni);
      candidates.push(uni);
    }
    if (i + 1 < tokens.length) {
      const bi = `${tokens[i]} ${tokens[i + 1]}`;
      if (!isNoisyTerm(bi, catalog) && !seenCand.has(bi)) {
        seenCand.add(bi);
        candidates.push(bi);
      }
    }
  }

  return {
    entities,
    tag_candidates: candidates.slice(0, 12),
    neverMergeViolations: assertNeverMerge(catalog),
  };
}
