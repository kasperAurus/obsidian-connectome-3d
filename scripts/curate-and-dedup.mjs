#!/usr/bin/env node
/**
 * Curación determinista + deduplicación en 2 capas.
 *
 * Uso:
 *   node scripts/curate-and-dedup.mjs --input <dir> --out <dir>
 *
 * Capa 1: SHA-256 de contenido normalizado → dedup-registry.json
 * Capa 2: contención/solapamiento por párrafos
 * Curación: aliases seguros + filtro de n-gramas ruidosos
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { curateConcepts, loadAliasCatalog } from './lib/curation.mjs';
import { deduplicateDocuments } from './lib/dedup.mjs';
import { parseFlatFrontmatter, serializeFlatFrontmatter } from './lib/frontmatter.mjs';
import { contentSha256 } from './lib/hash.mjs';
import { canonicalizeClass } from './lib/ontology.mjs';

function walkTextFiles(rootDir, curDir = rootDir, acc = []) {
  if (!fs.existsSync(curDir)) return acc;
  for (const entry of fs.readdirSync(curDir, { withFileTypes: true })) {
    const full = path.join(curDir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name.startsWith('.')) continue;
      walkTextFiles(rootDir, full, acc);
    } else if (entry.isFile() && /\.(md|txt)$/i.test(entry.name)) {
      acc.push(full);
    }
  }
  return acc;
}

function parseArgs(argv) {
  const args = { input: '', out: '' };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--input') args.input = argv[++i] ?? '';
    else if (argv[i] === '--out') args.out = argv[++i] ?? '';
  }
  if (!args.input || !args.out) {
    console.error('Uso: node scripts/curate-and-dedup.mjs --input <dir> --out <dir>');
    process.exit(1);
  }
  return args;
}

export function curateAndDedupDirectory(inputDir, outDir) {
  const catalog = loadAliasCatalog();
  const files = walkTextFiles(inputDir);
  const documents = files.map((abs) => {
    const rel = path.relative(inputDir, abs).replaceAll('\\', '/');
    const text = fs.readFileSync(abs, 'utf8');
    return { id: rel, path: rel, text, abs };
  });

  const registry = deduplicateDocuments(documents);
  const keptIds = new Set(registry.kept.map((k) => k.id));
  fs.mkdirSync(outDir, { recursive: true });

  const curated = [];
  for (const doc of documents) {
    if (!keptIds.has(doc.id)) continue;
    const parsed = parseFlatFrontmatter(doc.text);
    const body = parsed.ok ? parsed.body : doc.text;
    const curation = curateConcepts(`${parsed.ok ? parsed.data.title ?? '' : ''}\n${body}`, catalog);
    const sha = contentSha256(doc.text);

    let output = doc.text;
    if (parsed.ok) {
      const data = { ...parsed.data };
      data.schema_version = 2;
      if (data.class) data.class = canonicalizeClass(data.class);
      data.source_sha256 = data.source_sha256 || sha;
      const existingCandidates = Array.isArray(data.tag_candidates) ? data.tag_candidates : [];
      data.tag_candidates = Array.from(new Set([...existingCandidates, ...curation.tag_candidates]));
      if (curation.entities.length > 0) {
        const ents = Array.isArray(data.entities) ? data.entities : [];
        for (const ent of curation.entities) {
          const link = `[[${ent}]]`;
          if (!ents.includes(link)) ents.push(link);
        }
        data.entities = ents;
      }
      output = serializeFlatFrontmatter(data) + body;
    }

    const dest = path.join(outDir, doc.path);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, output, 'utf8');
    curated.push({ id: doc.id, entities: curation.entities, tag_candidates: curation.tag_candidates, sha256: sha });
  }

  const registryPath = path.join(outDir, 'dedup-registry.json');
  fs.writeFileSync(registryPath, JSON.stringify(registry, null, 2), 'utf8');
  const report = {
    inputDir,
    outDir,
    scanned: documents.length,
    kept: registry.kept.length,
    dropped: registry.dropped.length,
    layer1: registry.layer1.length,
    layer2: registry.layer2.length,
    curated,
  };
  fs.writeFileSync(path.join(outDir, 'curate-report.json'), JSON.stringify(report, null, 2), 'utf8');
  return { registry, report };
}

const isMain = process.argv[1] && path.basename(process.argv[1]) === 'curate-and-dedup.mjs';
if (isMain) {
  const args = parseArgs(process.argv);
  const { report } = curateAndDedupDirectory(args.input, args.out);
  console.log(JSON.stringify(report, null, 2));
}
