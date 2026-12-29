#!/usr/bin/env node
/**
 * Exportador 100% íntegro (sin alterar ni filtrar ningún chat ni mensaje) de una
 * exportación original de ChatGPT (`conversations-*.json`) hacia:
 *   1. `chatgpt_original_completo.json`  — Arreglo JSON unificado y ordenado cronológicamente
 *      con todos los objetos originales de conversación intactos bit a bit.
 *   2. `chatgpt_original_tipado.sqlite`  — Base SQLite 3 con tablas STRICT tipadas
 *      (`conversations`, `messages`), todas las ramas (activa y alternas), FTS5,
 *      índices cronológicos y vistas SQL listas para consultar.
 *   3. `schema.sql`                      — Definición DDL legible del esquema tipado.
 *
 * Uso:
 *   node tools/vault-pipeline/export-raw-gpt-db.mjs --input "<exportDir>" --out "<outDir>"
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA_SQL = `-- Base SQLite 3 tipada (STRICT) y ordenada de conversaciones originales de ChatGPT
-- Generada sin alterar, filtrar ni redactar ningún chat ni mensaje.

PRAGMA foreign_keys = ON;

CREATE TABLE conversations (
  seq_order               INTEGER NOT NULL,
  conversation_id         TEXT    PRIMARY KEY,
  title                   TEXT    NOT NULL,
  create_time             REAL,
  update_time             REAL,
  created_iso             TEXT,
  updated_iso             TEXT,
  created_year            INTEGER,
  created_month           INTEGER,
  default_model_slug      TEXT,
  is_archived             INTEGER NOT NULL DEFAULT 0,
  is_starred              INTEGER NOT NULL DEFAULT 0,
  current_node_id         TEXT,
  source_shard            TEXT    NOT NULL,
  total_nodes             INTEGER NOT NULL DEFAULT 0,
  active_message_count    INTEGER NOT NULL DEFAULT 0,
  user_message_count      INTEGER NOT NULL DEFAULT 0,
  assistant_message_count INTEGER NOT NULL DEFAULT 0,
  char_count              INTEGER NOT NULL DEFAULT 0,
  raw_json                TEXT    NOT NULL
) STRICT;

CREATE TABLE messages (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id   TEXT    NOT NULL REFERENCES conversations(conversation_id) ON DELETE CASCADE,
  node_id           TEXT    NOT NULL,
  parent_node_id    TEXT,
  message_order     INTEGER NOT NULL,
  is_active_branch  INTEGER NOT NULL DEFAULT 1,
  author_role       TEXT    NOT NULL,
  author_name       TEXT,
  content_type      TEXT,
  content_text      TEXT    NOT NULL,
  content_raw_json  TEXT    NOT NULL,
  create_time       REAL,
  created_iso       TEXT,
  model_slug        TEXT,
  status            TEXT,
  weight            REAL,
  char_count        INTEGER NOT NULL DEFAULT 0,
  UNIQUE(conversation_id, node_id)
) STRICT;

CREATE INDEX idx_conv_chronological ON conversations(create_time ASC, conversation_id ASC);
CREATE INDEX idx_conv_year_month    ON conversations(created_year ASC, created_month ASC);
CREATE INDEX idx_conv_model         ON conversations(default_model_slug);
CREATE INDEX idx_msg_conv_order     ON messages(conversation_id, is_active_branch DESC, message_order ASC);
CREATE INDEX idx_msg_role           ON messages(author_role);
CREATE INDEX idx_msg_time           ON messages(create_time ASC);

CREATE VIRTUAL TABLE messages_fts USING fts5(
  conversation_id UNINDEXED,
  node_id         UNINDEXED,
  title,
  author_role,
  content_text,
  tokenize = 'unicode61 remove_diacritics 2'
);

CREATE VIEW v_conversations_ordered AS
SELECT
  seq_order,
  conversation_id,
  title,
  created_iso,
  updated_iso,
  created_year,
  created_month,
  default_model_slug,
  is_archived,
  is_starred,
  active_message_count,
  user_message_count,
  assistant_message_count,
  char_count,
  source_shard
FROM conversations
ORDER BY seq_order ASC;

CREATE VIEW v_active_threads_ordered AS
SELECT
  c.seq_order,
  c.conversation_id,
  c.title,
  c.created_iso AS conversation_created_iso,
  m.message_order,
  m.node_id,
  m.author_role,
  m.content_type,
  m.created_iso AS message_created_iso,
  m.model_slug,
  m.content_text
FROM messages m
JOIN conversations c ON c.conversation_id = m.conversation_id
WHERE m.is_active_branch = 1
ORDER BY c.seq_order ASC, m.message_order ASC;

CREATE VIEW v_yearly_summary AS
SELECT
  created_year,
  created_month,
  COUNT(*)                     AS conversation_count,
  SUM(active_message_count)    AS total_active_messages,
  SUM(user_message_count)      AS total_user_messages,
  SUM(assistant_message_count) AS total_assistant_messages,
  SUM(char_count)              AS total_chars
FROM conversations
GROUP BY created_year, created_month
ORDER BY created_year ASC, created_month ASC;
`;

function parseArgs(argv) {
  let input = '';
  let out = '';
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--input') input = argv[++i] ?? '';
    else if (argv[i] === '--out') out = argv[++i] ?? '';
  }
  if (!input || !out) {
    console.error('Uso: node tools/vault-pipeline/export-raw-gpt-db.mjs --input "<exportDir>" --out "<outDir>"');
    process.exit(1);
  }
  return { input, out };
}

function toIsoOrNull(epochSec) {
  if (typeof epochSec !== 'number' || !Number.isFinite(epochSec) || epochSec <= 0) return null;
  const d = new Date(epochSec * 1000);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

function extractRawMessageText(message) {
  const content = message?.content;
  if (!content || typeof content !== 'object') return '';
  if (Array.isArray(content.parts)) {
    const out = [];
    for (const part of content.parts) {
      if (typeof part === 'string') {
        out.push(part);
      } else if (part && typeof part === 'object') {
        if (typeof part.text === 'string') out.push(part.text);
        else if (typeof part.content_type === 'string') out.push(`[${part.content_type}]`);
      }
    }
    return out.join('\n');
  }
  if (typeof content.text === 'string') return content.text;
  if (typeof content.result === 'string') return content.result;
  return '';
}

/**
 * Extrae TODOS los nodos con mensaje del árbol `mapping` en orden topológico/cronológico:
 * - Primero la rama principal activa (`current_node` -> raíz, invertida) con `isActiveBranch = 1`
 * - Luego cualquier nodo de rama alterna / reintento con `isActiveBranch = 0` (cero pérdida de datos)
 */
function extractAllOrderedMessages(conv) {
  const mapping = conv?.mapping;
  if (!mapping || typeof mapping !== 'object') return [];

  const activeSet = new Set();
  const activeOrder = [];
  let cursor = conv.current_node;
  const seenWalk = new Set();
  while (cursor && mapping[cursor] && !seenWalk.has(cursor)) {
    seenWalk.add(cursor);
    activeSet.add(cursor);
    activeOrder.push(cursor);
    cursor = mapping[cursor].parent;
  }
  activeOrder.reverse();

  const otherNodes = [];
  for (const [nodeId, node] of Object.entries(mapping)) {
    if (activeSet.has(nodeId)) continue;
    if (!node || !node.message) continue;
    otherNodes.push({
      nodeId,
      t: typeof node.message.create_time === 'number' ? node.message.create_time : 0,
    });
  }
  otherNodes.sort((a, b) => a.t - b.t || a.nodeId.localeCompare(b.nodeId));

  const ordered = [];
  let msgOrder = 0;

  const pushNode = (nodeId, isActive) => {
    const node = mapping[nodeId];
    const msg = node?.message;
    if (!msg) return;
    msgOrder++;
    const text = extractRawMessageText(msg);
    const ct = typeof msg.create_time === 'number' && Number.isFinite(msg.create_time) ? msg.create_time : null;
    const modelSlug =
      typeof msg.metadata?.model_slug === 'string'
        ? msg.metadata.model_slug
        : typeof msg.metadata?.default_model_slug === 'string'
          ? msg.metadata.default_model_slug
          : null;
    ordered.push({
      nodeId,
      parentNodeId: typeof node.parent === 'string' ? node.parent : null,
      messageOrder: msgOrder,
      isActiveBranch: isActive ? 1 : 0,
      authorRole: String(msg.author?.role ?? 'unknown'),
      authorName: typeof msg.author?.name === 'string' ? msg.author.name : null,
      contentType: typeof msg.content?.content_type === 'string' ? msg.content.content_type : null,
      contentText: text,
      contentRawJson: JSON.stringify(msg.content ?? null),
      createTime: ct,
      createdIso: toIsoOrNull(ct),
      modelSlug,
      status: typeof msg.status === 'string' ? msg.status : null,
      weight: typeof msg.weight === 'number' && Number.isFinite(msg.weight) ? msg.weight : null,
      charCount: text.length,
    });
  };

  for (const nodeId of activeOrder) pushNode(nodeId, true);
  for (const item of otherNodes) pushNode(item.nodeId, false);
  return ordered;
}

function main() {
  const t0 = Date.now();
  const { input, out } = parseArgs(process.argv);

  const shardFiles = fs
    .readdirSync(input)
    .filter((f) => /^conversations(?:-\d+)?\.json$/i.test(f))
    .sort();

  if (shardFiles.length === 0) {
    console.error(`No se encontraron archivos conversations*.json en ${input}`);
    process.exit(1);
  }

  fs.mkdirSync(out, { recursive: true });

  // 1. Cargar TODOS los chats originales sin tocar
  const entries = [];
  const seenIds = new Set();
  let duplicateIdCount = 0;

  for (const shard of shardFiles) {
    const rawArr = JSON.parse(fs.readFileSync(path.join(input, shard), 'utf8'));
    for (let idx = 0; idx < rawArr.length; idx++) {
      const conv = rawArr[idx];
      let convId = String(conv.conversation_id || conv.id || `${shard}#${idx}`);
      if (seenIds.has(convId)) {
        duplicateIdCount++;
        convId = `${convId}__dup_${duplicateIdCount}`;
      }
      seenIds.add(convId);
      const createTime =
        typeof conv.create_time === 'number' && Number.isFinite(conv.create_time)
          ? conv.create_time
          : null;
      const updateTime =
        typeof conv.update_time === 'number' && Number.isFinite(conv.update_time)
          ? conv.update_time
          : createTime;
      entries.push({
        convId,
        shard,
        createTime,
        updateTime,
        conv,
      });
    }
  }

  // Ordenar cronológicamente ascendente (los más antiguos primero -> los más recientes al final)
  entries.sort((a, b) => {
    const ta = a.createTime ?? 0;
    const tb = b.createTime ?? 0;
    if (ta !== tb) return ta - tb;
    return a.convId.localeCompare(b.convId);
  });

  // 2. Escribir `chatgpt_original_completo.json` íntegro y ordenado por streaming
  const jsonOutPath = path.join(out, 'chatgpt_original_completo.json');
  const fd = fs.openSync(jsonOutPath, 'w');
  fs.writeSync(fd, '[\n');
  for (let i = 0; i < entries.length; i++) {
    const rawStr = JSON.stringify(entries[i].conv);
    fs.writeSync(fd, i + 1 < entries.length ? `${rawStr},\n` : `${rawStr}\n`);
  }
  fs.writeSync(fd, ']\n');
  fs.closeSync(fd);

  // 3. Escribir `schema.sql`
  const schemaOutPath = path.join(out, 'schema.sql');
  fs.writeFileSync(schemaOutPath, SCHEMA_SQL, 'utf8');

  // 4. Construir `chatgpt_original_tipado.sqlite` (tablas STRICT + índices + FTS5 + vistas)
  const dbPath = path.join(out, 'chatgpt_original_tipado.sqlite');
  if (fs.existsSync(dbPath)) fs.rmSync(dbPath, { force: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
  db.exec(SCHEMA_SQL);

  const insConv = db.prepare(`
    INSERT INTO conversations (
      seq_order, conversation_id, title, create_time, update_time,
      created_iso, updated_iso, created_year, created_month,
      default_model_slug, is_archived, is_starred, current_node_id,
      source_shard, total_nodes, active_message_count,
      user_message_count, assistant_message_count, char_count, raw_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insMsg = db.prepare(`
    INSERT INTO messages (
      conversation_id, node_id, parent_node_id, message_order, is_active_branch,
      author_role, author_name, content_type, content_text, content_raw_json,
      create_time, created_iso, model_slug, status, weight, char_count
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insFts = db.prepare(`
    INSERT INTO messages_fts (conversation_id, node_id, title, author_role, content_text)
    VALUES (?, ?, ?, ?, ?)
  `);

  let totalMessages = 0;
  let totalActiveMessages = 0;
  let totalAltBranchMessages = 0;
  let totalUserMessages = 0;
  let totalAssistantMessages = 0;
  let totalChars = 0;

  db.exec('BEGIN');
  try {
    for (let i = 0; i < entries.length; i++) {
      const { convId, shard, createTime, updateTime, conv } = entries[i];
      const title = typeof conv.title === 'string' && conv.title.length > 0 ? conv.title : 'Sin título';
      const createdIso = toIsoOrNull(createTime);
      const updatedIso = toIsoOrNull(updateTime);
      const createdYear = createdIso ? Number(createdIso.slice(0, 4)) : null;
      const createdMonth = createdIso ? Number(createdIso.slice(5, 7)) : null;
      const defaultModel = typeof conv.default_model_slug === 'string' ? conv.default_model_slug : null;
      const isArchived = conv.is_archived ? 1 : 0;
      const isStarred = conv.is_starred ? 1 : 0;
      const currentNode = typeof conv.current_node === 'string' ? conv.current_node : null;
      const totalNodes = conv.mapping && typeof conv.mapping === 'object' ? Object.keys(conv.mapping).length : 0;

      const msgs = extractAllOrderedMessages(conv);
      let activeCnt = 0;
      let userCnt = 0;
      let asstCnt = 0;
      let convChars = 0;

      for (const m of msgs) {
        if (m.isActiveBranch === 1) {
          activeCnt++;
          if (m.authorRole === 'user') userCnt++;
          else if (m.authorRole === 'assistant') asstCnt++;
          convChars += m.charCount;
        }
      }

      const rawJson = JSON.stringify(conv);
      insConv.run(
        i + 1,
        convId,
        title,
        createTime,
        updateTime,
        createdIso,
        updatedIso,
        createdYear,
        createdMonth,
        defaultModel,
        isArchived,
        isStarred,
        currentNode,
        shard,
        totalNodes,
        activeCnt,
        userCnt,
        asstCnt,
        convChars,
        rawJson,
      );

      for (const m of msgs) {
        insMsg.run(
          convId,
          m.nodeId,
          m.parentNodeId,
          m.messageOrder,
          m.isActiveBranch,
          m.authorRole,
          m.authorName,
          m.contentType,
          m.contentText,
          m.contentRawJson,
          m.createTime,
          m.createdIso,
          m.modelSlug,
          m.status,
          m.weight,
          m.charCount,
        );
        if (m.contentText.length > 0) {
          insFts.run(convId, m.nodeId, title, m.authorRole, m.contentText);
        }
        totalMessages++;
        if (m.isActiveBranch === 1) totalActiveMessages++;
        else totalAltBranchMessages++;
      }

      totalUserMessages += userCnt;
      totalAssistantMessages += asstCnt;
      totalChars += convChars;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  db.exec('PRAGMA optimize;');
  db.exec('PRAGMA journal_mode = DELETE;');

  // 5. Verificación 1:1 en SQL + JSON
  const dbConvCount = db.prepare('SELECT COUNT(*) AS n FROM conversations').get().n;
  const dbMsgCount = db.prepare('SELECT COUNT(*) AS n FROM messages').get().n;
  const dateRange = db.prepare('SELECT MIN(created_iso) AS first_iso, MAX(created_iso) AS last_iso FROM conversations WHERE created_iso IS NOT NULL').get();
  const roleBreakdown = db.prepare('SELECT author_role, COUNT(*) AS n FROM messages GROUP BY author_role ORDER BY n DESC').all();
  const yearly = db.prepare('SELECT created_year, COUNT(*) AS chats, SUM(active_message_count) AS msgs FROM conversations GROUP BY created_year ORDER BY created_year ASC').all();
  db.close();

  const jsonBytes = fs.statSync(jsonOutPath).size;
  const dbBytes = fs.statSync(dbPath).size;

  // Verificación de parseo completo del JSON unificado
  const verifiedJsonArr = JSON.parse(fs.readFileSync(jsonOutPath, 'utf8'));

  console.log(
    JSON.stringify(
      {
        elapsedMs: Date.now() - t0,
        shardsProcessed: shardFiles.length,
        sourceConversations: entries.length,
        jsonVerifiedConversations: verifiedJsonArr.length,
        sqliteConversations: dbConvCount,
        integrity1to1: entries.length === verifiedJsonArr.length && entries.length === dbConvCount,
        duplicateIdsDisambiguated: duplicateIdCount,
        sqliteMessagesTotal: dbMsgCount,
        activeBranchMessages: totalActiveMessages,
        alternateBranchMessages: totalAltBranchMessages,
        activeUserMessages: totalUserMessages,
        activeAssistantMessages: totalAssistantMessages,
        totalActiveChars: totalChars,
        dateRange,
        roleBreakdown,
        yearly,
        outputs: {
          jsonPath: jsonOutPath,
          jsonSizeMB: Number((jsonBytes / (1024 * 1024)).toFixed(2)),
          sqlitePath: dbPath,
          sqliteSizeMB: Number((dbBytes / (1024 * 1024)).toFixed(2)),
          schemaPath: schemaOutPath,
        },
      },
      null,
      2,
    ),
  );
}

main();
