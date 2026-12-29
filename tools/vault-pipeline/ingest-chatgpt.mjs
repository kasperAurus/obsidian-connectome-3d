#!/usr/bin/env node
/**
 * Pipeline completo de ingesta offline de exportación ChatGPT -> Bóveda Obsidian + SQLite FTS5 + indice.json + neurona.v1.jsonl + Batch API JSONL.
 *
 * Ejemplo:
 *   node tools/vault-pipeline/ingest-chatgpt.mjs \
 *     --input "<exportDir>" \
 *     --vault "<vaultDir>" \
 *     --out "<vaultDir>/_pipeline"
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import {
  CLASS_BY_ID,
  CLASS_TAXONOMY,
  analyzeCorpus,
  capitalizeTerm,
  normalizeAscii,
  slugifyTag,
} from './classifier.mjs';
import {
  buildBatchApiRequests,
  buildLightweightGraphIndex,
  buildSqliteFtsIndex,
} from './fts-index.mjs';
import { loadManifest, saveManifest, sha256Hex, writeIdempotentNote } from './manifest.mjs';
import { redactSensitive, scanText } from './privacy-scanner.mjs';

function parseArgs(argv) {
  const args = { input: '', vault: '', out: '', redactPii: false, maxNoteChars: 24000 };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--input') args.input = argv[++i] ?? '';
    else if (k === '--vault') args.vault = argv[++i] ?? '';
    else if (k === '--out') args.out = argv[++i] ?? '';
    else if (k === '--redact-pii') args.redactPii = true;
    else if (k === '--max-note-chars') args.maxNoteChars = Number(argv[++i] ?? 24000);
  }
  if (!args.input || !args.vault) {
    console.error('Uso: node ingest-chatgpt.mjs --input <exportDir> --vault <vaultDir> [--out <outDir>] [--redact-pii]');
    process.exit(1);
  }
  if (!args.out) args.out = path.join(args.vault, '_pipeline');
  return args;
}

function sanitizeFileName(raw) {
  const cleaned = (raw || 'Conversacion sin titulo')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/[\[\]#^|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (cleaned || 'Conversacion sin titulo').slice(0, 84).trim();
}

function extractMessageText(message) {
  const content = message?.content;
  if (!content) return '';
  if (Array.isArray(content.parts)) {
    const pieces = [];
    for (const part of content.parts) {
      if (typeof part === 'string') {
        pieces.push(part);
      } else if (part && typeof part === 'object' && typeof part.text === 'string') {
        pieces.push(part.text);
      }
    }
    return pieces.join('\n').trim();
  }
  if (typeof content.text === 'string') return content.text.trim();
  return '';
}

/**
 * Recorre la rama activa desde `current_node` hacia la raíz para omitir reintentos huérfanos.
 */
function extractActiveThread(conv) {
  const mapping = conv.mapping;
  if (!mapping || typeof mapping !== 'object') return [];

  const chain = [];
  const visited = new Set();
  let cursor = conv.current_node;

  if (cursor && mapping[cursor]) {
    while (cursor && !visited.has(cursor)) {
      visited.add(cursor);
      const node = mapping[cursor];
      if (!node) break;
      if (node.message) chain.push(node.message);
      cursor = node.parent;
    }
    chain.reverse();
  } else {
    // Fallback cronológico si no existe current_node
    for (const node of Object.values(mapping)) {
      if (node?.message) chain.push(node.message);
    }
    chain.sort((a, b) => (a.create_time ?? 0) - (b.create_time ?? 0));
  }

  const messages = [];
  for (const msg of chain) {
    const role = msg.author?.role;
    if (role !== 'user' && role !== 'assistant') continue;
    const text = extractMessageText(msg);
    if (!text) continue;
    messages.push({
      role,
      text,
      createTime: typeof msg.create_time === 'number' ? Math.floor(msg.create_time) : 0,
    });
  }
  return messages;
}

function escapeYaml(str) {
  return `"${String(str ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ')}"`;
}

function formatDateIso(sec) {
  if (!sec || !Number.isFinite(sec)) return '2025-01-01';
  return new Date(sec * 1000).toISOString().slice(0, 10);
}

function main() {
  const t0 = Date.now();
  const args = parseArgs(process.argv);

  const shardFiles = fs
    .readdirSync(args.input)
    .filter((f) => /^conversations-\d+\.json$/i.test(f))
    .sort();

  if (shardFiles.length === 0) {
    console.error(`No se encontraron archivos conversations-*.json en ${args.input}`);
    process.exit(1);
  }

  console.log(`[1/6] Leyendo ${shardFiles.length} shards desde exportación ChatGPT...`);
  const rawConversations = [];
  const usedTitles = new Map();
  const privacyTotals = {};
  let notesWithPrivacyFindings = 0;
  let totalSecretsRedacted = 0;

  for (const shard of shardFiles) {
    const arr = JSON.parse(fs.readFileSync(path.join(args.input, shard), 'utf8'));
    for (const c of arr) {
      const id = String(c.conversation_id || c.id || sha256Hex(`${shard}:${c.title}:${c.create_time}`).slice(0, 16));
      const messages = extractActiveThread(c);
      if (messages.length === 0) continue;

      const createTime = Math.floor(Number(c.create_time) || 0);
      const updateTime = Math.floor(Number(c.update_time) || createTime);
      const rawTitle = sanitizeFileName(c.title || messages[0].text.slice(0, 64));

      // Garantizar título único para wikilinks sin colisiones en Obsidian
      const titleKey = normalizeAscii(rawTitle);
      const dupCount = usedTitles.get(titleKey) ?? 0;
      usedTitles.set(titleKey, dupCount + 1);
      const noteTitle =
        dupCount === 0
          ? rawTitle
          : `${rawTitle.slice(0, 68)} (${formatDateIso(createTime)}-${dupCount + 1})`;

      const userPieces = [];
      const assistantPieces = [];
      let totalWords = 0;
      let codeBlockCount = 0;
      let fullJoined = '';

      for (const m of messages) {
        const words = m.text.split(/\s+/).filter(Boolean).length;
        totalWords += words;
        const cb = (m.text.match(/```/g) || []).length;
        codeBlockCount += Math.floor(cb / 2);

        if (m.role === 'user') userPieces.push(m.text);
        else assistantPieces.push(m.text);
      }

      fullJoined = `${rawTitle}\n${userPieces.join('\n')}\n${assistantPieces.join('\n')}`;
      const scan = scanText(fullJoined);
      if (scan.hasFindings) {
        notesWithPrivacyFindings++;
        for (const [k, v] of Object.entries(scan.counts)) {
          privacyTotals[k] = (privacyTotals[k] ?? 0) + v;
        }
      }

      // Redactar secretos siempre antes de persistir a disco
      const cleanedMessages = [];
      let redactedHere = 0;
      for (const m of messages) {
        const res = redactSensitive(m.text, { redactPii: args.redactPii });
        redactedHere += res.redactedCount;
        cleanedMessages.push({ ...m, text: res.text });
      }
      totalSecretsRedacted += redactedHere;

      const infoDensity = Number(
        Math.min(1, Math.log1p(totalWords) / Math.log1p(6000) * 0.72 + Math.min(1, messages.length / 24) * 0.28).toFixed(3),
      );
      const excerptRaw = (userPieces[0] || cleanedMessages[0].text).replace(/\s+/g, ' ').trim();
      const excerpt = redactSensitive(excerptRaw, { redactPii: true }).text.slice(0, 320);

      rawConversations.push({
        id,
        sourceHash: sha256Hex(`${id}|${updateTime}|${messages.length}|${totalWords}`),
        title: rawTitle,
        noteTitle,
        slug: slugifyTag(noteTitle) || id.slice(0, 12),
        createTime,
        updateTime,
        modelSlug: c.default_model_slug ?? null,
        isStarred: Boolean(c.is_starred),
        isArchived: Boolean(c.is_archived),
        messages: cleanedMessages,
        messageCount: messages.length,
        userMessages: userPieces.length,
        assistantMessages: assistantPieces.length,
        wordCount: totalWords,
        codeBlockCount,
        infoDensity,
        userTextSample: userPieces.join('\n').slice(0, 10000),
        assistantTextSample: assistantPieces.join('\n').slice(0, 10000),
        excerpt,
        privacy: {
          hasFindings: scan.hasFindings,
          counts: scan.counts,
          redactedSecrets: redactedHere > 0,
        },
        // Campos que completa analyzeCorpus:
        clase: 'referencia-general',
        secondaryClase: null,
        tags: [],
        keywords: [],
        topicTerms: [],
        relations: [],
        futureConcepts: [],
        matchedHubs: [],
      });
    }
  }

  console.log(`[2/6] Analizando TF-IDF, Clases, Tags y Relaciones Tipadas para ${rawConversations.length} conversaciones...`);
  const { conceptHubs, futureConceptsPool } = analyzeCorpus(rawConversations);

  // Estadísticas por clase y por tipo de relación
  const classCounts = {};
  const relTypeCounts = {};
  for (const c of rawConversations) {
    classCounts[c.clase] = (classCounts[c.clase] ?? 0) + 1;
    for (const r of c.relations) {
      relTypeCounts[r.type] = (relTypeCounts[r.type] ?? 0) + 1;
    }
  }

  console.log('[3/6] Escribiendo notas Markdown idempotentes (conversaciones + MOCs + Concept Hubs)...');
  const manifestPath = path.join(args.out, 'manifest.v1.json');
  const manifest = loadManifest(manifestPath);
  const writeStats = { created: 0, updated: 0, unchanged: 0, 'preserved-manual-edit': 0 };

  const allNeuronas = [];
  const hubTitleByTerm = new Map();
  for (const h of conceptHubs) {
    hubTitleByTerm.set(h.term, `Concepto — ${capitalizeTerm(h.term)}`);
  }

  // 3a. Notas de conversación
  for (const c of rawConversations) {
    const classMeta = CLASS_BY_ID.get(c.clase) ?? CLASS_TAXONOMY[CLASS_TAXONOMY.length - 1];
    const mocTitle = `MOC — ${classMeta.label}`;
    const createdIso = formatDateIso(c.createTime);
    const relPath = path.posix.join('90_Fuentes', 'chat', createdIso.slice(0, 4), createdIso.slice(5, 7), `${c.noteTitle}.md`);

    const yamlLines = [
      '---',
      'schema_version: 2',
      `id: ${escapeYaml(`src_${c.id.replace(/[^a-z0-9_]/gi, '_').toLowerCase().slice(0, 40)}`)}`,
      'class: source',
      'subtipo: chat_export',
      'registro: conversacion',
      `title: ${escapeYaml(c.noteTitle)}`,
      `source_id: ${escapeYaml(c.id)}`,
      `source_sha256: ${c.sourceHash.length === 64 ? c.sourceHash : c.sourceHash.padEnd(64, '0').slice(0, 64)}`,
      `created: ${formatDateIso(c.createTime)}`,
      `updated: ${formatDateIso(c.updateTime)}`,
      `word_count: ${c.wordCount}`,
      'tags:',
      '  - dom/referencia_general',
      '  - fmt/consulta',
      '  - reg/conversacion',
      'tag_candidates: []',
      'parent: []',
      'concepts: []',
      'entities: []',
      'project: []',
      'related: []',
      'sources: []',
      'continues: []',
      'contradicts: []',
      '---',
      '',
    ];

    const bodyLines = [
      `# ${c.noteTitle}`,
      '',
      `> **Clase:** [[${mocTitle}]] · **Fecha:** ${formatDateIso(c.createTime)} · **Mensajes:** ${c.messageCount} · **Palabras:** ${c.wordCount}`,
      '',
    ];

    if (c.matchedHubs.length > 0 || c.futureConcepts.length > 0) {
      const conceptsParts = [];
      for (const term of c.matchedHubs) {
        conceptsParts.push(`[[${hubTitleByTerm.get(term)}]]`);
      }
      for (const fut of c.futureConcepts) {
        conceptsParts.push(`[[Concepto Futuro — ${fut}]]`);
      }
      bodyLines.push(`**Conceptos clave:** ${conceptsParts.join(' · ')}`, '');
    }

    if (c.relations.length > 0) {
      bodyLines.push('## Relaciones tipadas');
      for (const rel of c.relations) {
        const shared = rel.sharedTerms.length > 0 ? ` *(${rel.sharedTerms.join(', ')})*` : '';
        bodyLines.push(`- **${rel.type}** → [[${rel.targetTitle}]] · peso \`${rel.weight.toFixed(2)}\`${shared}`);
      }
      bodyLines.push('');
    }

    bodyLines.push('## Registro de conversación', '');
    let charBudget = args.maxNoteChars;
    let truncated = false;
    for (const m of c.messages) {
      const heading = m.role === 'user' ? '### Usuario' : '### Asistente';
      const chunk = m.text.length > 6000 ? `${m.text.slice(0, 6000)}\n\n*(mensaje recortado en nota; completo en SQLite FTS5)*` : m.text;
      if (charBudget - chunk.length < 0 && bodyLines.length > 20) {
        truncated = true;
        break;
      }
      bodyLines.push(heading, '', chunk, '');
      charBudget -= chunk.length;
    }
    if (truncated) {
      bodyLines.push('> *Conversación extensa recortada en Markdown para agilidad en Obsidian; texto íntegro indexado en `search-index.sqlite` (FTS5).*', '');
    }

    const mdContent = yamlLines.join('\n') + bodyLines.join('\n');
    const st = writeIdempotentNote({
      manifest,
      sourceId: c.id,
      sourceHash: c.sourceHash,
      vaultDir: args.vault,
      relPath,
      content: mdContent,
      mtimeSec: c.updateTime,
    });
    writeStats[st] = (writeStats[st] ?? 0) + 1;

    // Relaciones incluyendo hubs y MOC para neurona.v1 + indice.json
    const combinedRelations = [
      ...c.relations.map((r) => ({
        targetId: r.targetId,
        targetTitle: r.targetTitle,
        type: r.type,
        weight: r.weight,
        sharedTerms: r.sharedTerms,
      })),
      ...c.matchedHubs.map((term) => ({
        targetId: `hub:${slugifyTag(term)}`,
        targetTitle: hubTitleByTerm.get(term),
        type: 'relacionado',
        weight: 0.42,
        sharedTerms: [term],
      })),
    ];

    allNeuronas.push({
      schemaVersion: 'neurona.v1',
      id: c.id,
      source: 'chatgpt-export',
      sha256: c.sourceHash,
      title: c.noteTitle,
      slug: c.slug,
      kind: 'conversacion',
      clase: c.clase,
      secondaryClase: c.secondaryClase,
      tags: c.tags,
      keywords: c.keywords,
      relations: combinedRelations,
      futureConcepts: c.futureConcepts.map((f) => `Concepto Futuro — ${f}`),
      metrics: {
        messageCount: c.messageCount,
        userMessages: c.userMessages,
        assistantMessages: c.assistantMessages,
        wordCount: c.wordCount,
        codeBlockCount: c.codeBlockCount,
        infoDensity: c.infoDensity,
        createTime: c.createTime,
        updateTime: c.updateTime,
        modelSlug: c.modelSlug,
        isStarred: c.isStarred,
        isArchived: c.isArchived,
      },
      privacy: c.privacy,
      summary: {
        excerpt: c.excerpt,
        batchStatus: 'pending-batch',
      },
      relPath,
      ftsBody: c.messages.map((m) => m.text).join('\n').slice(0, 60000),
    });
  }

  // 3b. Notas MOC por Clase (00-MOCs/)
  const nowSec = Math.floor(Date.now() / 1000);
  for (const cls of CLASS_TAXONOMY) {
    const members = rawConversations
      .filter((c) => c.clase === cls.id)
      .sort((a, b) => b.infoDensity - a.infoDensity || b.wordCount - a.wordCount);
    if (members.length === 0) continue;

    const mocTitle = `MOC — ${cls.label}`;
    const relPath = path.posix.join('10_MOCs', `${mocTitle}.md`);
    const topMembers = members.slice(0, 28);
    const mdLines = [
      '---',
      'schema_version: 2',
      `id: "moc_${cls.id.replace(/-/g, '_')}"`,
      'class: moc',
      `title: ${escapeYaml(mocTitle)}`,
      `source_id: "moc:${cls.id}"`,
      `source_sha256: ${sha256Hex(mocTitle + cls.id)}`,
      'created: 2025-01-01',
      'updated: 2025-01-01',
      'tags:',
      '  - dom/referencia_general',
      '  - fmt/mapa',
      '---',
      '',
      `# ${mocTitle}`,
      '',
      `Mapa de contenido generado automáticamente para **${cls.label}** (${members.length} conversaciones indexadas).`,
      '',
      '## Conversaciones principales (mayor densidad)',
      ...topMembers.map(
        (m) => `- [[${m.noteTitle}]] · ${formatDateIso(m.createTime)} · ${m.wordCount} palabras`,
      ),
      '',
    ];
    const mdContent = mdLines.join('\n');
    const sourceHash = sha256Hex(mdContent);
    const st = writeIdempotentNote({
      manifest,
      sourceId: `moc:${cls.id}`,
      sourceHash,
      vaultDir: args.vault,
      relPath,
      content: mdContent,
      mtimeSec: members[0].updateTime || nowSec,
    });
    writeStats[st] = (writeStats[st] ?? 0) + 1;

    allNeuronas.push({
      schemaVersion: 'neurona.v1',
      id: `moc:${cls.id}`,
      source: 'chatgpt-export',
      sha256: sourceHash,
      title: mocTitle,
      slug: `moc-${cls.id}`,
      kind: 'moc-clase',
      clase: cls.id,
      secondaryClase: null,
      tags: [`clase/${cls.id}`, 'tipo/moc'],
      keywords: [],
      relations: topMembers.map((m) => ({
        targetId: m.id,
        targetTitle: m.noteTitle,
        type: 'fuente-de',
        weight: 0.55,
        sharedTerms: [],
      })),
      futureConcepts: [],
      metrics: {
        messageCount: members.length,
        userMessages: 0,
        assistantMessages: 0,
        wordCount: members.length * 10,
        codeBlockCount: 0,
        infoDensity: 0.95,
        createTime: members[members.length - 1].createTime || nowSec,
        updateTime: members[0].updateTime || nowSec,
        modelSlug: null,
        isStarred: false,
        isArchived: false,
      },
      privacy: { hasFindings: false, counts: {}, redactedSecrets: false },
      summary: { excerpt: `MOC de ${cls.label} con ${members.length} conversaciones.`, batchStatus: 'local-only' },
      relPath,
      ftsBody: `${mocTitle} ${cls.label}`,
    });
  }

  // 3c. Notas Concept Hub transversales (00-Conceptos/)
  for (const hub of conceptHubs) {
    const hubTitle = hubTitleByTerm.get(hub.term);
    const relPath = path.posix.join('20_Conceptos', `${hubTitle}.md`);
    const linked = rawConversations.filter((c) => c.matchedHubs.includes(hub.term)).slice(0, 30);
    if (linked.length < 3) continue;

    // Clase dominante del concepto
    const clsFreq = new Map();
    for (const c of linked) clsFreq.set(c.clase, (clsFreq.get(c.clase) ?? 0) + 1);
    const domClase = Array.from(clsFreq.entries()).sort((a, b) => b[1] - a[1])[0][0];

    const mdLines = [
      '---',
      'schema_version: 2',
      `id: "con_${hub.slug.replace(/-/g, '_')}"`,
      'class: concept',
      `title: ${escapeYaml(hubTitle)}`,
      `source_id: "hub:${hub.slug}"`,
      `source_sha256: ${sha256Hex(hubTitle + hub.slug)}`,
      'created: 2025-01-01',
      'updated: 2025-01-01',
      'tags:',
      '  - dom/referencia_general',
      '  - fmt/concepto',
      '---',
      '',
      `# ${hubTitle}`,
      '',
      `Concepto puente extraído por TF-IDF (presente en ${hub.df} conversaciones).`,
      '',
      '## Conversaciones conectadas',
      ...linked.map((m) => `- [[${m.noteTitle}]] *(${m.clase})*`),
      '',
    ];
    const mdContent = mdLines.join('\n');
    const sourceHash = sha256Hex(mdContent);
    const st = writeIdempotentNote({
      manifest,
      sourceId: `hub:${hub.slug}`,
      sourceHash,
      vaultDir: args.vault,
      relPath,
      content: mdContent,
      mtimeSec: linked[0].updateTime || nowSec,
    });
    writeStats[st] = (writeStats[st] ?? 0) + 1;

    allNeuronas.push({
      schemaVersion: 'neurona.v1',
      id: `hub:${hub.slug}`,
      source: 'chatgpt-export',
      sha256: sourceHash,
      title: hubTitle,
      slug: `concepto-${hub.slug}`,
      kind: 'concepto-hub',
      clase: domClase,
      secondaryClase: null,
      tags: [`tema/${hub.slug}`, 'tipo/concepto-hub'],
      keywords: [{ term: hub.term, score: Number(hub.score.toFixed(3)) }],
      relations: linked.map((m) => ({
        targetId: m.id,
        targetTitle: m.noteTitle,
        type: 'relacionado',
        weight: 0.45,
        sharedTerms: [hub.term],
      })),
      futureConcepts: [],
      metrics: {
        messageCount: linked.length,
        userMessages: 0,
        assistantMessages: 0,
        wordCount: linked.length * 12,
        codeBlockCount: 0,
        infoDensity: 0.85,
        createTime: linked[linked.length - 1].createTime || nowSec,
        updateTime: linked[0].updateTime || nowSec,
        modelSlug: null,
        isStarred: false,
        isArchived: false,
      },
      privacy: { hasFindings: false, counts: {}, redactedSecrets: false },
      summary: { excerpt: `Hub conceptual de ${hub.term} (${hub.df} conversaciones).`, batchStatus: 'local-only' },
      relPath,
      ftsBody: `${hubTitle} ${hub.term}`,
    });
  }

  saveManifest(manifestPath, manifest);

  // 4. Guardar neuronas.v1.jsonl (contrato canónico sin el cuerpo masivo)
  console.log('[4/6] Exportando neuronas.v1.jsonl, indice.json y batch-requests.jsonl...');
  fs.mkdirSync(args.out, { recursive: true });
  const neuronasJsonlPath = path.join(args.out, 'neuronas.v1.jsonl');
  const jsonlLines = allNeuronas.map(({ relPath: _r, ftsBody: _f, ...canonical }) => JSON.stringify(canonical));
  fs.writeFileSync(neuronasJsonlPath, jsonlLines.join('\n') + '\n', 'utf8');

  // Nodos futuros únicos para indice.json
  const futureMap = new Map();
  for (const n of allNeuronas) {
    for (const f of n.futureConcepts) {
      const id = `future:${f.toLowerCase()}`;
      if (!futureMap.has(id)) futureMap.set(id, { id, label: f });
    }
  }
  const indexStats = buildLightweightGraphIndex(
    path.join(args.out, 'indice.json'),
    allNeuronas,
    Array.from(futureMap.values()),
  );
  const batchCount = buildBatchApiRequests(path.join(args.out, 'batch-requests.jsonl'), allNeuronas);

  // 5. Construir índice SQLite + FTS5
  console.log('[5/6] Construyendo índice SQLite + FTS5 (search-index.sqlite)...');
  const sqlitePath = path.join(args.out, 'search-index.sqlite');
  buildSqliteFtsIndex(sqlitePath, allNeuronas);

  // 6. Reporte de privacidad (solo agregados, cero secretos en claro)
  console.log('[6/6] Generando privacy-report.json...');
  const elapsedMs = Date.now() - t0;
  const report = {
    generatedAt: new Date().toISOString(),
    elapsedMs,
    conversationsProcessed: rawConversations.length,
    totalNeuronas: allNeuronas.length,
    futureConceptsCount: futureMap.size,
    graphIndex: indexStats,
    batchApiRequests: batchCount,
    writeStats,
    classDistribution: classCounts,
    relationTypeDistribution: relTypeCounts,
    privacy: {
      notesWithFindings: notesWithPrivacyFindings,
      totalSecretsRedactedInMarkdown: totalSecretsRedacted,
      redactPiiEnabled: args.redactPii,
      aggregateCounts: privacyTotals,
    },
    futurePoolTopSample: futureConceptsPool.slice(0, 10).map((f) => capitalizeTerm(f.term)),
  };
  fs.writeFileSync(path.join(args.out, 'privacy-report.json'), JSON.stringify(report, null, 2), 'utf8');

  console.log('\n=== RESUMEN PIPELINE CHATGPT -> OBSIDIAN CONNECTOME 3D ===');
  console.log(JSON.stringify(report, null, 2));
}

main();
