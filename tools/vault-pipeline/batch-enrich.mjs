#!/usr/bin/env node
/**
 * Fase D (Opcional) — Enriquecedor por lotes vía Batch API (Gemini o OpenAI)
 * con validación estricta contra taxonomía cerrada, protección `human_edited` y auditoría determinista.
 *
 * 1) Preparar lotes limpios (250 chats/lote, PII y secretos redactados antes de salir del equipo):
 *    node tools/vault-pipeline/batch-enrich.mjs --mode prepare --vault "<vaultDir>" --provider gemini --chunk-size 250
 *    node tools/vault-pipeline/batch-enrich.mjs --mode prepare --vault "<vaultDir>" --provider openai --chunk-size 250
 *
 * 2) Aplicar resultados devueltos por Batch API (valida 0 errores con audit-vault.mjs):
 *    node tools/vault-pipeline/batch-enrich.mjs --mode apply --vault "<vaultDir>" --results "<resultados.jsonl>"
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { auditVault, parseFlatFrontmatter } from './audit-vault.mjs';
import { sha256Hex } from './manifest.mjs';
import { redactSensitive } from './privacy-scanner.mjs';

function parseArgs(argv) {
  const args = {
    mode: '',
    vault: '',
    provider: 'gemini',
    model: '',
    chunkSize: 250,
    results: '',
  };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--mode') args.mode = argv[++i] ?? '';
    else if (k === '--vault') args.vault = argv[++i] ?? '';
    else if (k === '--provider') args.provider = (argv[++i] ?? 'gemini').toLowerCase();
    else if (k === '--model') args.model = argv[++i] ?? '';
    else if (k === '--chunk-size') args.chunkSize = Math.max(25, Number(argv[++i] ?? 250));
    else if (k === '--results') args.results = argv[++i] ?? '';
  }
  if (!args.mode || !args.vault) {
    console.error(
      'Uso:\n  node batch-enrich.mjs --mode prepare --vault <vaultDir> [--provider gemini|openai] [--chunk-size 250]\n  node batch-enrich.mjs --mode apply --vault <vaultDir> --results <results.jsonl>',
    );
    process.exit(1);
  }
  return args;
}

function buildResponseSchema(taxonomy) {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['executive_summary', 'domain', 'tags', 'confidence', 'key_decisions', 'contradicts_titles'],
    properties: {
      executive_summary: {
        type: 'string',
        description: 'Resumen ejecutivo conciso de 2 oraciones en español sobre qué aporta esta conversación.',
      },
      domain: {
        type: 'string',
        enum: taxonomy.domains,
      },
      tags: {
        type: 'array',
        maxItems: 5,
        items: { type: 'string', enum: taxonomy.tags },
      },
      confidence: {
        type: 'string',
        enum: ['high', 'medium', 'low'],
      },
      key_decisions: {
        type: 'array',
        maxItems: 3,
        items: { type: 'string' },
      },
      contradicts_titles: {
        type: 'array',
        maxItems: 2,
        items: { type: 'string' },
        description: 'Solo si esta nota refuta o corrige explícitamente un concepto/nota conocida.',
      },
    },
  };
}

function runPrepare(args) {
  const indexDir = path.join(args.vault, '00_Meta', 'index');
  const reqPath = path.join(indexDir, 'batch_requests.jsonl');
  const taxPath = path.join(args.vault, '00_Meta', 'taxonomias', 'tags.json');

  if (!fs.existsSync(reqPath) || !fs.existsSync(taxPath)) {
    console.error('No se encontró 00_Meta/index/batch_requests.jsonl o tags.json. Corre compile-vault.mjs primero.');
    process.exit(1);
  }

  const taxonomy = JSON.parse(fs.readFileSync(taxPath, 'utf8'));
  const schema = buildResponseSchema(taxonomy);
  const rawLines = fs
    .readFileSync(reqPath, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const outDir = path.join(indexDir, 'batch_chunks');
  fs.mkdirSync(outDir, { recursive: true });

  const modelName =
    args.model ||
    (args.provider === 'openai' ? 'gpt-4.1-mini' : 'gemini-2.5-flash');

  const systemPrompt =
    'Eres un curador determinista de bóvedas Obsidian. Responde SOLO en JSON estricto siguiendo el esquema. Prohibido inventar tags fuera de la lista permitida. Redacta un resumen ejecutivo de 2 oraciones claras en español y extrae decisiones clave.';

  let chunkIdx = 0;
  let totalPrepared = 0;
  let totalPiiRedacted = 0;
  const writtenFiles = [];

  for (let start = 0; start < rawLines.length; start += args.chunkSize) {
    chunkIdx++;
    const slice = rawLines.slice(start, start + args.chunkSize);
    const outLines = [];

    for (const line of slice) {
      const item = JSON.parse(line);
      const safeTitle = redactSensitive(item.input?.title ?? '', { redactPii: true });
      const safeExcerpt = redactSensitive(item.input?.excerpt ?? '', { redactPii: true });
      totalPiiRedacted += safeTitle.redactedCount + safeExcerpt.redactedCount;

      const userPayload = JSON.stringify({
        uid: item.input?.uid,
        title: safeTitle.text,
        created: item.input?.created,
        current_domain: item.input?.current_domain,
        current_tags: item.input?.current_tags,
        word_count: item.input?.word_count,
        excerpt: safeExcerpt.text,
      });

      if (args.provider === 'openai') {
        outLines.push(
          JSON.stringify({
            custom_id: item.custom_id,
            method: 'POST',
            url: '/v1/chat/completions',
            body: {
              model: modelName,
              temperature: 0.1,
              response_format: {
                type: 'json_schema',
                json_schema: { name: 'neurona_enrichment_v1', strict: true, schema },
              },
              messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userPayload },
              ],
            },
          }),
        );
      } else {
        // Gemini Batch API JSONL format
        outLines.push(
          JSON.stringify({
            key: item.custom_id,
            request: {
              model: `models/${modelName}`,
              systemInstruction: { parts: [{ text: systemPrompt }] },
              contents: [{ role: 'user', parts: [{ text: userPayload }] }],
              generationConfig: {
                temperature: 0.1,
                responseMimeType: 'application/json',
                responseSchema: schema,
              },
            },
          }),
        );
      }
      totalPrepared++;
    }

    const fileName = `${args.provider}_chunk_${String(chunkIdx).padStart(3, '0')}.jsonl`;
    const absOut = path.join(outDir, fileName);
    fs.writeFileSync(absOut, outLines.join('\n') + '\n', 'utf8');
    writtenFiles.push(fileName);
  }

  console.log(
    JSON.stringify(
      {
        mode: 'prepare',
        provider: args.provider,
        model: modelName,
        totalPrepared,
        chunks: writtenFiles.length,
        chunkSize: args.chunkSize,
        piiRedactedBeforeExport: totalPiiRedacted,
        outputDir: outDir,
        files: writtenFiles,
      },
      null,
      2,
    ),
  );
}

function extractResultPayload(lineObj) {
  const key = lineObj.custom_id ?? lineObj.key ?? '';
  // Formato directo `{ custom_id, result: {...} }`
  if (lineObj.result && typeof lineObj.result === 'object') {
    return { key, payload: lineObj.result };
  }
  // OpenAI Batch API
  const openaiContent = lineObj.response?.body?.choices?.[0]?.message?.content;
  if (typeof openaiContent === 'string') {
    return { key, payload: JSON.parse(openaiContent) };
  }
  // Gemini Batch API
  const geminiText = lineObj.response?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (typeof geminiText === 'string') {
    return { key, payload: JSON.parse(geminiText) };
  }
  return { key, payload: null };
}

function replaceYamlField(raw, fieldName, formattedValueBlock) {
  const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fmMatch) return raw;
  const fm = fmMatch[1];
  const rest = raw.slice(fmMatch[0].length);
  const re = new RegExp(`^${fieldName}:(?:[^\\r\\n]*)(?:\\r?\\n  - [^\\r\\n]*)*`, 'm');
  if (!re.test(fm)) return raw;
  const updatedFm = fm.replace(re, formattedValueBlock);
  return `---\n${updatedFm}\n---${rest}`;
}

function runApply(args) {
  if (!args.results || !fs.existsSync(args.results)) {
    console.error(`Archivo de resultados no encontrado: ${args.results}`);
    process.exit(1);
  }

  const taxPath = path.join(args.vault, '00_Meta', 'taxonomias', 'tags.json');
  const manifestPath = path.join(args.vault, '00_Meta', 'manifests', 'ingest_manifest.json');
  const taxonomy = JSON.parse(fs.readFileSync(taxPath, 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const allowedDomains = new Set(taxonomy.domains);
  const allowedTags = new Set(taxonomy.tags);

  // Mapa uid -> relPath y basename existente (para validar `contradicts` sin enlaces rotos)
  const uidToRel = new Map();
  const validBasenames = new Map();
  for (const [relPath, entry] of Object.entries(manifest.notes ?? {})) {
    if (entry?.uid) uidToRel.set(entry.uid, relPath);
    const base = path.basename(relPath, '.md');
    validBasenames.set(base.toLowerCase(), base);
  }

  const lines = fs
    .readFileSync(args.results, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const stats = {
    processed: 0,
    applied: 0,
    skippedHumanEdited: 0,
    skippedMissingNote: 0,
    invalidJson: 0,
    rejectedTagsMovedToCandidates: 0,
  };

  for (const line of lines) {
    stats.processed++;
    let parsed;
    try {
      parsed = extractResultPayload(JSON.parse(line));
    } catch {
      stats.invalidJson++;
      continue;
    }
    if (!parsed.payload) {
      stats.invalidJson++;
      continue;
    }

    const uid = String(parsed.key).replace(/^enrich::/, '');
    const relPath = uidToRel.get(uid);
    if (!relPath) {
      stats.skippedMissingNote++;
      continue;
    }

    const absPath = path.join(args.vault, relPath);
    if (!fs.existsSync(absPath)) {
      stats.skippedMissingNote++;
      continue;
    }

    const diskContent = fs.readFileSync(absPath, 'utf8');
    const prevMeta = manifest.notes[relPath];
    const diskHash = sha256Hex(diskContent);

    // Protección estricta contra sobrescribir ediciones humanas
    if (/^human_edited:\s*true\b/m.test(diskContent) || (prevMeta && diskHash !== prevMeta.written_sha256)) {
      stats.skippedHumanEdited++;
      continue;
    }

    const fmParsed = parseFlatFrontmatter(diskContent);
    if (!fmParsed.ok || !fmParsed.data) continue;

    let nextContent = diskContent;
    const p = parsed.payload;

    // 1. Dominio y confianza (solo si pertenecen a taxonomía cerrada)
    if (typeof p.domain === 'string' && allowedDomains.has(p.domain)) {
      nextContent = replaceYamlField(nextContent, 'domain', `domain: "${p.domain}"`);
    }
    if (p.confidence === 'high' || p.confidence === 'medium' || p.confidence === 'low') {
      nextContent = replaceYamlField(nextContent, 'confidence', `confidence: "${p.confidence}"`);
    }

    // 2. Tags cerrados (máx 5); cualquier tag inventado se deriva a tag_candidates
    if (Array.isArray(p.tags) && p.tags.length > 0) {
      const cleanTags = [];
      const extraCandidates = Array.isArray(fmParsed.data.tag_candidates)
        ? [...fmParsed.data.tag_candidates]
        : [];
      for (const t of p.tags) {
        const str = String(t).trim().toLowerCase();
        if (allowedTags.has(str)) {
          if (!cleanTags.includes(str) && cleanTags.length < 5) cleanTags.push(str);
        } else if (str) {
          stats.rejectedTagsMovedToCandidates++;
          if (!extraCandidates.includes(str)) extraCandidates.push(str);
        }
      }
      if (cleanTags.length > 0) {
        const block = `tags:\n${cleanTags.map((t) => `  - "${t}"`).join('\n')}`;
        nextContent = replaceYamlField(nextContent, 'tags', block);
      }
      if (extraCandidates.length > 0) {
        const cBlock = `tag_candidates:\n${extraCandidates.slice(0, 6).map((t) => `  - "${String(t).replace(/"/g, '')}"`).join('\n')}`;
        nextContent = replaceYamlField(nextContent, 'tag_candidates', cBlock);
      }
    }

    // 3. Relaciones `contradicts` (solo si el destino existe realmente en la bóveda)
    if (Array.isArray(p.contradicts_titles) && p.contradicts_titles.length > 0) {
      const validContradicts = [];
      for (const cand of p.contradicts_titles) {
        const hit = validBasenames.get(String(cand).trim().toLowerCase());
        if (hit && !validContradicts.includes(`[[${hit}]]`)) {
          validContradicts.push(`[[${hit}]]`);
        }
      }
      if (validContradicts.length > 0) {
        const block = `contradicts:\n${validContradicts.map((c) => `  - "${c}"`).join('\n')}`;
        nextContent = replaceYamlField(nextContent, 'contradicts', block);
      }
    }

    // 4. Inyectar resumen ejecutivo verificado (escapando [[ accidentales)
    if (typeof p.executive_summary === 'string' && p.executive_summary.trim()) {
      const safeSum = redactSensitive(p.executive_summary.trim(), { redactPii: true })
        .text.replace(/\[\[/g, '\\[\\[').replace(/\]\]/g, '\\]\\]');
      const decisionsBlock =
        Array.isArray(p.key_decisions) && p.key_decisions.length > 0
          ? `\n> **Decisiones clave:** ${p.key_decisions.map((d) => String(d).replace(/\[\[/g, '\\[\\[').replace(/\]\]/g, '\\]\\]')).join(' · ')}`
          : '';
      nextContent = nextContent.replace(
        /^> \*\*Resumen ejecutivo[^\r\n]*/m,
        `> **Resumen ejecutivo (Batch IA):** ${safeSum}${decisionsBlock}`,
      );
    }

    fs.writeFileSync(absPath, nextContent, 'utf8');
    manifest.notes[relPath].written_sha256 = sha256Hex(nextContent);
    stats.applied++;
  }

  manifest.updated_at = new Date().toISOString();
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

  const audit = auditVault(args.vault);

  const logPath = path.join(args.vault, '00_Meta', 'log.md');
  fs.appendFileSync(
    logPath,
    `\n## ${new Date().toISOString()} — Enriquecimiento Batch API\n- **Aplicados:** ${stats.applied}/${stats.processed} (human_edited protegidos: ${stats.skippedHumanEdited}, tags rechazados -> tag_candidates: ${stats.rejectedTagsMovedToCandidates})\n- **Auditoría post-batch:** ok=${audit.ok}, errores=${audit.errorCount}\n`,
    'utf8',
  );

  console.log(JSON.stringify({ mode: 'apply', stats, auditOk: audit.ok, errorCount: audit.errorCount }, null, 2));
  process.exit(audit.ok ? 0 : 1);
}

const args = parseArgs(process.argv);
if (args.mode === 'prepare') runPrepare(args);
else if (args.mode === 'apply') runApply(args);
else {
  console.error(`Modo desconocido: "${args.mode}". Usa "prepare" o "apply".`);
  process.exit(1);
}
