#!/usr/bin/env node
/**
 * Fase C / D — Compilador determinista de bóveda Obsidian desde exportación ChatGPT.
 *
 * Implementa:
 *  - Carpetas estrictas por clase ontológica (`00_Meta/`, `10_MOCs/`, `20_Conceptos/`, `30_Entidades/`, `40_Proyectos/`, `50_Sintesis/`, `90_Fuentes/gpt/YYYY/MM/`)
 *  - Triaje en 3 niveles: Nivel 0 (`skipped`), Nivel 1 (`source`), Nivel 2 (`concept`/`entity`/`project`/`synthesis`)
 *  - Árbol jerárquico de conceptos real (`MOC -> Pilar -> Subconcepto`) + minería TF-IDF/Bigramas + malla lateral Ochiai (cero enlaces inventados)
 *  - Enlazado rápido de chats por índice invertido TF-IDF (`continues` + `related`)
 *  - YAML 100% plano (`schema_version: 2`) validable por `audit-vault.mjs` con 0 errores
 *  - División automática de chats >15,000 palabras en partes conectadas vía `continues`
 *  - Manifiesto idempotente (`00_Meta/manifests/ingest_manifest.json`) con protección `human_edited` y hash
 *  - Indexado en 3 capas: Obsidian Bases (`.base`), SQLite+FTS5 (`vault_fts.sqlite`), `indice.json` + trío (`index.md`, `log.md`, `hot.md`) + `concept_tree.md`
 *
 * Uso piloto (50 chats estratificados):
 *   node tools/vault-pipeline/compile-vault.mjs --input "<exportDir>" --vault "<vaultDir>" --pilot 50
 * Uso completo (2,135+ chats):
 *   node tools/vault-pipeline/compile-vault.mjs --input "<exportDir>" --vault "<vaultDir>" [--limit N --offset M] [--redact-pii]
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { auditVault } from './audit-vault.mjs';
import { normalizeAscii, tokenizeText } from './classifier.mjs';
import {
  buildConceptHierarchyAndMesh,
  buildEntityLateralMesh,
  linkActiveChatsFast,
  mineCorpusConcepts,
  renderConceptTreeMarkdown,
} from './concept-tree.mjs';
import { sha256Hex } from './manifest.mjs';
import { redactSensitive, scanText } from './privacy-scanner.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MAX_WORDS_PER_PART = 15000;

const DOMAIN_META = {
  ingenieria_software: {
    label: 'Ingeniería de Software',
    keywords: ['codigo', 'programacion', 'javascript', 'typescript', 'python', 'html', 'css', 'react', 'node', 'npm', 'git', 'github', 'sql', 'sqlite', 'postgres', 'api', 'docker', 'linux', 'windows', 'powershell', 'servidor', 'backend', 'frontend', 'vite', 'esbuild', 'funcion', 'json', 'regex', 'algoritmo', 'debug', 'bug', 'script', 'plugin', 'electron', 'swift', 'ios', 'android', 'rust', 'wasm', 'arquitectura', 'monorepo', 'worker'],
  },
  ia_modelos: {
    label: 'IA y Modelos',
    keywords: ['inteligencia', 'artificial', 'llm', 'gpt', 'chatgpt', 'openai', 'claude', 'anthropic', 'gemini', 'deepseek', 'llama', 'ollama', 'prompt', 'prompts', 'prompting', 'agente', 'agentes', 'rag', 'embedding', 'embeddings', 'vector', 'transformer', 'finetuning', 'lora', 'dataset', 'entrenamiento', 'modelo', 'modelos', 'inferencia', 'tokens', 'mcp', 'antigravity', 'cursor', 'copilot', 'midjourney', 'diffusion', 'whisper', 'pytorch', 'langchain'],
  },
  grafos_3d: {
    label: 'Grafos y Conectómica 3D',
    keywords: ['grafo', 'grafos', 'conectoma', 'conectoma3d', 'webgl', 'webgl2', 'webgpu', 'shader', 'shaders', 'glsl', 'wgsl', 'matcap', 'octree', 'barnes', 'leiden', 'linlog', 'modularidad', 'instancing', 'canvas', 'oklch', 'bezier', 'pathfinder', 'topologia', 'topologico', 'nodos', 'aristas', 'clusters', 'wkwebview'],
  },
  ciencia_salud: {
    label: 'Ciencia y Salud',
    keywords: ['salud', 'medico', 'medicina', 'sintoma', 'sintomas', 'dolor', 'tratamiento', 'diagnostico', 'medicamento', 'dosis', 'vitamina', 'suplemento', 'nutricion', 'proteina', 'calorias', 'dieta', 'ayuno', 'sueno', 'ejercicio', 'musculo', 'hipertrofia', 'cardio', 'entrenar', 'gimnasio', 'lesion', 'fisioterapia', 'biologia', 'genetica', 'celula', 'quimica', 'fisica', 'cuantica', 'matematica', 'calculo', 'estadistica', 'sangre', 'presion'],
  },
  neurociencia_cognicion: {
    label: 'Neurociencia y Cognición',
    keywords: ['cerebro', 'neurociencia', 'sinapsis', 'neuronal', 'dopamina', 'serotonina', 'cortisol', 'plasticidad', 'cognitivo', 'cognicion', 'memoria', 'atencion', 'psicologia', 'terapia', 'emocional', 'estres', 'ansiedad', 'habito', 'neurogenesis', 'hipocampo', 'corteza'],
  },
  negocios_finanzas: {
    label: 'Negocios y Finanzas',
    keywords: ['negocio', 'negocios', 'empresa', 'startup', 'emprendimiento', 'cliente', 'clientes', 'venta', 'ventas', 'marketing', 'embudo', 'marca', 'branding', 'producto', 'precio', 'cotizacion', 'presupuesto', 'finanzas', 'inversion', 'invertir', 'acciones', 'bolsa', 'etf', 'credito', 'prestamo', 'banco', 'impuestos', 'sat', 'factura', 'contabilidad', 'rentabilidad', 'margen', 'roi', 'kpi', 'estrategia', 'mercado', 'contrato', 'legal', 'salario', 'freelance'],
  },
  diseno_creatividad: {
    label: 'Diseño y Creatividad',
    keywords: ['diseno', 'ux', 'ui', 'interfaz', 'figma', 'canva', 'photoshop', 'illustrator', 'blender', 'render', 'iluminacion', 'textura', 'color', 'paleta', 'tipografia', 'logo', 'icono', 'animacion', 'video', 'edicion', 'fotografia', 'camara', 'audio', 'musica', 'cancion', 'acordes', 'guitarra', 'piano', 'podcast', 'ilustracion', 'estetica', 'wireframe', 'arte'],
  },
  educacion_estudio: {
    label: 'Educación y Estudio',
    keywords: ['estudio', 'estudiar', 'aprender', 'aprendizaje', 'curso', 'universidad', 'examen', 'tarea', 'tesis', 'investigacion', 'paper', 'ensayo', 'bibliografia', 'cita', 'apa', 'libro', 'libros', 'lectura', 'resumen', 'teoria', 'historia', 'filosofia', 'etica', 'logica', 'epistemologia', 'sociologia', 'economia', 'politica', 'ingles', 'gramatica', 'vocabulario', 'flashcards', 'anki'],
  },
  productividad_sistemas: {
    label: 'Productividad y Sistemas',
    keywords: ['obsidian', 'notion', 'zettelkasten', 'pkm', 'boveda', 'vault', 'markdown', 'backlinks', 'moc', 'etiquetas', 'rutina', 'productividad', 'enfoque', 'pomodoro', 'agenda', 'calendario', 'planificacion', 'metas', 'okr', 'gtd', 'kanban', 'prioridades', 'organizacion', 'sistema', 'sistemas', 'flujo', 'checklist', 'plantilla', 'diario', 'journal', 'gestion', 'disciplina'],
  },
  escritura_comunicacion: {
    label: 'Escritura y Comunicación',
    keywords: ['redactar', 'redaccion', 'escribir', 'escritura', 'correo', 'email', 'carta', 'whatsapp', 'guion', 'discurso', 'presentacion', 'diapositivas', 'pitch', 'storytelling', 'narrativa', 'novela', 'cuento', 'poema', 'personaje', 'copywriting', 'linkedin', 'newsletter', 'blog', 'comunicacion', 'negociacion', 'persuasion', 'ortografia', 'informe'],
  },
  vida_practica: {
    label: 'Vida Práctica',
    keywords: ['receta', 'recetas', 'cocina', 'cocinar', 'ingredientes', 'comida', 'desayuno', 'cena', 'restaurante', 'cafe', 'viaje', 'viajes', 'vuelo', 'hotel', 'itinerario', 'auto', 'coche', 'carro', 'casa', 'hogar', 'reparacion', 'compra', 'regalo', 'familia', 'mascota', 'perro', 'gato', 'planta', 'pelicula', 'serie', 'anime', 'videojuego', 'futbol', 'tramite', 'ropa', 'calzado'],
  },
  referencia_general: {
    label: 'Referencia General',
    keywords: [],
  },
};

const SUB_TAG_RULES = [
  { tag: 'sub/automatizacion', words: ['automatizacion', 'pipeline', 'workflow', 'script', 'cron', 'batch', 'webhook'] },
  { tag: 'sub/datos_y_busqueda', words: ['sqlite', 'fts5', 'sql', 'postgres', 'dataset', 'indice', 'busqueda', 'schema', 'json'] },
  { tag: 'sub/arquitectura_web', words: ['react', 'nextjs', 'vite', 'frontend', 'backend', 'api', 'http', 'html', 'css'] },
  { tag: 'sub/movil_ios', words: ['ios', 'iphone', 'ipad', 'wkwebview', 'swift', 'android', 'movil'] },
  { tag: 'sub/prompts_agentes', words: ['prompt', 'prompts', 'agente', 'agentes', 'mcp', 'rag', 'embeddings', 'llm'] },
  { tag: 'sub/rendimiento_gpu', words: ['webgl', 'webgl2', 'webgpu', 'shader', 'fps', 'octree', 'barnes', 'matcap', 'gpu'] },
  { tag: 'sub/nutricion_ejercicio', words: ['nutricion', 'proteina', 'calorias', 'hipertrofia', 'gimnasio', 'entrenamiento', 'musculo', 'dieta', 'creatina'] },
  { tag: 'sub/clinica_sintomas', words: ['sintoma', 'sintomas', 'diagnostico', 'tratamiento', 'medicamento', 'dosis', 'dolor', 'lesion', 'fisioterapia'] },
  { tag: 'sub/psicologia_habitos', words: ['psicologia', 'ansiedad', 'estres', 'terapia', 'habito', 'habitos', 'emocional', 'dopamina', 'sueno'] },
  { tag: 'sub/finanzas_inversion', words: ['finanzas', 'inversion', 'etf', 'acciones', 'credito', 'prestamo', 'hipoteca', 'presupuesto', 'ahorro'] },
  { tag: 'sub/impuestos_legal', words: ['impuestos', 'sat', 'factura', 'cfdi', 'contrato', 'legal', 'abogado', 'tramite'] },
  { tag: 'sub/ventas_marketing', words: ['ventas', 'marketing', 'branding', 'embudo', 'clientes', 'copywriting', 'marca'] },
  { tag: 'sub/estrategia_producto', words: ['estrategia', 'producto', 'startup', 'negocio', 'roi', 'kpi', 'propuesta'] },
  { tag: 'sub/ux_ui_visual', words: ['ux', 'ui', 'figma', 'tipografia', 'paleta', 'interfaz', 'wireframe', 'color'] },
  { tag: 'sub/audio_video_3d', words: ['blender', 'render', 'video', 'fotografia', 'camara', 'audio', 'musica', 'podcast'] },
  { tag: 'sub/pkm_obsidian', words: ['obsidian', 'zettelkasten', 'pkm', 'boveda', 'backlinks', 'markdown', 'notion'] },
  { tag: 'sub/investigacion_academica', words: ['tesis', 'paper', 'investigacion', 'bibliografia', 'ensayo', 'filosofia', 'teoria'] },
  { tag: 'sub/idiomas_comunicacion', words: ['ingles', 'gramatica', 'traduccion', 'redaccion', 'correo', 'guion', 'discurso'] },
  { tag: 'sub/hardware_tecnologia', words: ['hardware', 'magsafe', 'bateria', 'laptop', 'ssd', 'audifonos', 'microfono', 'celular'] },
  { tag: 'sub/viajes_movilidad', words: ['viaje', 'vuelo', 'hotel', 'emigrar', 'visa', 'pasaporte', 'auto', 'coche'] },
  { tag: 'sub/hogar_cocina', words: ['receta', 'cocina', 'ingredientes', 'hogar', 'casa', 'reparacion', 'planta'] },
  { tag: 'sub/entretenimiento_cultura', words: ['pelicula', 'serie', 'anime', 'videojuego', 'juego', 'libro', 'novela'] },
];

const DOMAIN_KW_MAP = new Map();
for (const [dom, meta] of Object.entries(DOMAIN_META)) {
  for (const kw of meta.keywords) {
    if (!DOMAIN_KW_MAP.has(kw)) DOMAIN_KW_MAP.set(kw, []);
    DOMAIN_KW_MAP.get(kw).push(dom);
  }
}

function parseArgs(argv) {
  const args = {
    input: '',
    vault: '',
    pilot: 0,
    limit: 0,
    offset: 0,
    redactPii: false,
    maxConcepts: 115,
  };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--input') args.input = argv[++i] ?? '';
    else if (k === '--vault') args.vault = argv[++i] ?? '';
    else if (k === '--pilot') args.pilot = Number(argv[++i] ?? 50);
    else if (k === '--limit') args.limit = Number(argv[++i] ?? 0);
    else if (k === '--offset') args.offset = Number(argv[++i] ?? 0);
    else if (k === '--max-concepts') args.maxConcepts = Number(argv[++i] ?? 115);
    else if (k === '--redact-pii') args.redactPii = true;
  }
  if (!args.input || !args.vault) {
    console.error('Uso: node compile-vault.mjs --input <exportDir> --vault <vaultDir> [--pilot 50] [--limit N --offset M] [--redact-pii]');
    process.exit(1);
  }
  return args;
}

function sanitizeFilePart(raw, maxLen = 48) {
  return (raw || 'sin_titulo')
    .replace(/[<>:"/\\|?*\x00-\x1f\[\]#^]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen)
    .trim();
}

function slugSnake(raw, maxLen = 36) {
  return normalizeAscii(raw || 'item')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, maxLen) || 'item';
}

function isoDate(sec) {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return '2025-01-01';
  return new Date(sec * 1000).toISOString().slice(0, 10);
}

function extractMessageText(message) {
  const content = message?.content;
  if (!content) return '';
  if (Array.isArray(content.parts)) {
    const out = [];
    for (const p of content.parts) {
      if (typeof p === 'string') out.push(p);
      else if (p && typeof p === 'object' && typeof p.text === 'string') out.push(p.text);
    }
    return out.join('\n').trim();
  }
  if (typeof content.text === 'string') return content.text.trim();
  return '';
}

function extractActiveThread(conv) {
  const mapping = conv.mapping;
  if (!mapping || typeof mapping !== 'object') return [];
  const chain = [];
  const visited = new Set();
  let cur = conv.current_node;
  if (cur && mapping[cur]) {
    while (cur && !visited.has(cur)) {
      visited.add(cur);
      const node = mapping[cur];
      if (!node) break;
      if (node.message) chain.push(node.message);
      cur = node.parent;
    }
    chain.reverse();
  } else {
    for (const node of Object.values(mapping)) {
      if (node?.message) chain.push(node.message);
    }
    chain.sort((a, b) => (a.create_time ?? 0) - (b.create_time ?? 0));
  }
  const msgs = [];
  for (const m of chain) {
    const role = m.author?.role;
    if (role !== 'user' && role !== 'assistant') continue;
    const text = extractMessageText(m);
    if (!text) continue;
    msgs.push({
      role,
      text,
      createTime: typeof m.create_time === 'number' ? Math.floor(m.create_time) : 0,
    });
  }
  return msgs;
}

function escapeRawWikilinks(text) {
  // Cerrar fences ``` desbalanceados dentro de un mensaje para no romper el resto de la nota en Obsidian
  const fenceCount = (text.match(/```/g) || []).length;
  let balanced = fenceCount % 2 === 1 ? `${text}\n\`\`\`` : text;
  const parts = balanced.split(/(```[\s\S]*?```)/g);
  for (let i = 0; i < parts.length; i += 2) {
    parts[i] = parts[i].replace(/\[\[/g, '\\[\\[').replace(/\]\]/g, '\\]\\]');
  }
  return parts.join('');
}

function q(str) {
  return `"${String(str ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ').trim()}"`;
}

function formatFlatYaml(obj) {
  const lines = ['---'];
  for (const [k, v] of Object.entries(obj)) {
    if (Array.isArray(v)) {
      if (v.length === 0) {
        lines.push(`${k}: []`);
      } else {
        lines.push(`${k}:`);
        for (const item of v) {
          lines.push(`  - ${typeof item === 'string' ? q(item) : String(item)}`);
        }
      }
    } else if (typeof v === 'boolean' || typeof v === 'number') {
      lines.push(`${k}: ${v}`);
    } else if (/^\d{4}-\d{2}-\d{2}$/.test(String(v))) {
      lines.push(`${k}: ${v}`);
    } else {
      lines.push(`${k}: ${q(v)}`);
    }
  }
  lines.push('---', '');
  return lines.join('\n');
}

function loadJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function bootstrapMetaFolder(vaultDir, taxonomy, aliasesDict) {
  const metaDir = path.join(vaultDir, '00_Meta');
  for (const sub of ['schemas', 'taxonomias', 'manifests', 'index', 'templates', 'bases']) {
    fs.mkdirSync(path.join(metaDir, sub), { recursive: true });
  }

  const repoSchemasDir = path.join(__dirname, 'schemas');
  for (const cls of taxonomy.classes) {
    const src = path.join(repoSchemasDir, `${cls}.v1.json`);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(metaDir, 'schemas', `${cls}.v1.json`));
    }
  }

  fs.writeFileSync(path.join(metaDir, 'taxonomias', 'tags.json'), JSON.stringify(taxonomy, null, 2), 'utf8');
  fs.writeFileSync(path.join(metaDir, 'taxonomias', 'aliases.json'), JSON.stringify(aliasesDict, null, 2), 'utf8');

  const templates = {
    'source.md': `---\nschema_version: 2\nuid: "gpt_YYYY_MM_DD_id"\nclass: "source"\ntitle: "Título"\naliases: []\ncreated: 2026-01-01\nupdated: 2026-01-01\nstatus: "archived"\nconfidence: "medium"\ndomain: "referencia_general"\ntags:\n  - "dom/referencia_general"\n  - "fmt/consulta"\ntag_candidates: []\nparent: []\nconcepts: []\nentities: []\nproject: []\nrelated: []\ncontinues: []\ncontradicts: []\nsource_platform: "chatgpt"\nsource_id: ""\nsource_sha256: ""\nhuman_edited: false\nword_count: 0\n---\n\n# Título\n`,
    'concept.md': `---\nschema_version: 2\nuid: "con_nombre"\nclass: "concept"\ntitle: "Concepto"\naliases: []\ncreated: 2026-01-01\nupdated: 2026-01-01\nstatus: "curated"\nconfidence: "high"\ndomain: "referencia_general"\ntags:\n  - "dom/referencia_general"\n  - "fmt/concepto"\ntag_candidates: []\nparent: []\nrelated: []\nsources: []\nentities: []\nproject: []\ncontradicts: []\nsource_sha256: ""\nhuman_edited: false\nword_count: 0\n---\n\n# Concepto\n`,
    'entity.md': `---\nschema_version: 2\nuid: "ent_nombre"\nclass: "entity"\ntitle: "Entidad"\nentity_type: "herramienta"\naliases: []\ncreated: 2026-01-01\nupdated: 2026-01-01\nstatus: "curated"\nconfidence: "high"\ndomain: "referencia_general"\ntags:\n  - "dom/referencia_general"\n  - "fmt/entidad"\ntag_candidates: []\nparent: []\nconcepts: []\nrelated: []\nsources: []\nproject: []\nsource_sha256: ""\nhuman_edited: false\nword_count: 0\n---\n\n# Entidad\n`,
    'project.md': `---\nschema_version: 2\nuid: "prj_nombre"\nclass: "project"\ntitle: "Proyecto"\naliases: []\ncreated: 2026-01-01\nupdated: 2026-01-01\nstatus: "curated"\nconfidence: "medium"\ndomain: "referencia_general"\ntags:\n  - "dom/referencia_general"\n  - "fmt/proyecto"\ntag_candidates: []\nparent: []\nconcepts: []\nentities: []\nsources: []\nrelated: []\nsource_sha256: ""\nhuman_edited: false\nword_count: 0\n---\n\n# Proyecto\n`,
    'synthesis.md': `---\nschema_version: 2\nuid: "syn_nombre"\nclass: "synthesis"\ntitle: "Síntesis"\naliases: []\ncreated: 2026-01-01\nupdated: 2026-01-01\nstatus: "curated"\nconfidence: "medium"\ndomain: "referencia_general"\ntags:\n  - "dom/referencia_general"\n  - "fmt/sintesis"\ntag_candidates: []\nparent: []\nconcepts: []\nentities: []\nproject: []\nsources: []\ncontinues: []\ncontradicts: []\nsource_sha256: ""\nhuman_edited: false\nword_count: 0\n---\n\n# Síntesis\n`,
    'moc.md': `---\nschema_version: 2\nuid: "moc_dominio"\nclass: "moc"\ntitle: "MOC - Dominio"\naliases: []\ncreated: 2026-01-01\nupdated: 2026-01-01\nstatus: "evergreen"\nconfidence: "high"\ndomain: "referencia_general"\ntags:\n  - "dom/referencia_general"\n  - "fmt/mapa"\nconcepts: []\nentities: []\nproject: []\nrelated: []\nhuman_edited: false\nword_count: 0\n---\n\n# MOC - Dominio\n`,
  };
  for (const [name, content] of Object.entries(templates)) {
    fs.writeFileSync(path.join(metaDir, 'templates', name), content, 'utf8');
  }

  const baseDistilled = `filters:
  and:
    - file.ext == "md"
    - '!file.folder.startsWith("00_Meta")'
    - '!file.folder.startsWith("90_Fuentes")'
views:
  - type: table
    name: "Conocimiento Destilado"
    order:
      - class
      - domain
      - title
      - status
      - confidence
      - updated
      - word_count
`;
  const baseSources = `filters:
  and:
    - file.folder.startsWith("90_Fuentes/gpt")
    - class == "source"
views:
  - type: table
    name: "Fuentes ChatGPT"
    order:
      - created
      - domain
      - title
      - triage_level
      - confidence
      - word_count
      - status
`;
  const baseProjects = `filters:
  or:
    - class == "project"
    - class == "synthesis"
views:
  - type: table
    name: "Proyectos y Síntesis"
    order:
      - class
      - domain
      - title
      - status
      - updated
      - word_count
`;
  fs.writeFileSync(path.join(metaDir, 'bases', 'Conocimiento_Destilado.base'), baseDistilled, 'utf8');
  fs.writeFileSync(path.join(metaDir, 'bases', 'Fuentes_GPT.base'), baseSources, 'utf8');
  fs.writeFileSync(path.join(metaDir, 'bases', 'Proyectos_y_Sintesis.base'), baseProjects, 'utf8');
}

function loadIngestManifest(manifestPath) {
  if (fs.existsSync(manifestPath)) {
    try {
      const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (m && m.sources && m.notes) return m;
    } catch {
      // Recrear si estaba corrupto
    }
  }
  return {
    schema_version: 2,
    updated_at: new Date().toISOString(),
    sources: {},
    notes: {},
  };
}

function writeProtectedNote(manifest, vaultDir, relPath, metaObj, body, mtimeSec) {
  const absPath = path.join(vaultDir, relPath);
  if (metaObj.uid && !metaObj.id) metaObj.id = metaObj.uid;
  if (!metaObj.source_id) metaObj.source_id = String(metaObj.id ?? metaObj.uid ?? '');
  if (!metaObj.source_sha256) metaObj.source_sha256 = sha256Hex(body);
  const content = formatFlatYaml(metaObj) + body;
  const nextHash = sha256Hex(content);
  const prev = manifest.notes[relPath];

  if (fs.existsSync(absPath)) {
    const diskContent = fs.readFileSync(absPath, 'utf8');
    if (/^human_edited:\s*true\b/m.test(diskContent)) {
      return 'preserved_human';
    }
    const diskHash = sha256Hex(diskContent);
    if (prev && diskHash !== prev.written_sha256) {
      manifest.notes[relPath].human_edited = true;
      return 'preserved_human';
    }
    if (prev && diskHash === nextHash) {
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
      // Ignorar si falla utimes
    }
  }

  const state = prev ? 'updated' : 'created';
  manifest.notes[relPath] = {
    uid: metaObj.uid,
    class: metaObj.class,
    written_sha256: nextHash,
    source_sha256: metaObj.source_sha256 ?? '',
    human_edited: false,
  };
  return state;
}

function compileAliasMatchers(aliasesDict) {
  const compileList = (list) =>
    list.map((item) => ({
      ...item,
      regexes: item.aliases.map(
        (al) => new RegExp(`\\b${normalizeAscii(al).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`),
      ),
    }));
  return {
    entities: compileList(aliasesDict.entities),
    concepts: compileList(aliasesDict.concepts),
  };
}

function classifyChat(chat, compiledAliases, allowedTagsSet) {
  const fullNorm = normalizeAscii(`${chat.title}\n${chat.userSample}\n${chat.assistantSample}`);
  const tokens = tokenizeText(`${chat.title} ${chat.title} ${chat.title} ${chat.userSample} ${chat.assistantSample.slice(0, 4000)}`);

  const tf = new Map();
  for (const tok of tokens) tf.set(tok, (tf.get(tok) ?? 0) + 1);

  const domScores = new Map();
  if (chat.codeBlocks >= 2) {
    domScores.set('ingenieria_software', Math.min(7, chat.codeBlocks * 1.4));
  }
  for (const [tok, count] of tf.entries()) {
    const doms = DOMAIN_KW_MAP.get(tok);
    if (!doms) continue;
    for (const d of doms) {
      domScores.set(d, (domScores.get(d) ?? 0) + Math.log1p(count) * 1.4);
    }
  }

  const rankedDoms = Array.from(domScores.entries()).sort((a, b) => b[1] - a[1]);
  let domain = 'referencia_general';
  let secondaryDomain = null;
  let confidence = 'low';

  if (rankedDoms.length > 0 && rankedDoms[0][1] >= 2.0) {
    domain = rankedDoms[0][0];
    confidence = rankedDoms[0][1] >= 5.5 ? 'high' : 'medium';
    if (rankedDoms.length > 1 && rankedDoms[1][1] >= rankedDoms[0][1] * 0.55 && rankedDoms[1][1] >= 2.2) {
      secondaryDomain = rankedDoms[1][0];
    }
  }

  // Sub-tema controlado (`sub/*`)
  let bestSubTag = null;
  let bestSubScore = 0;
  for (const rule of SUB_TAG_RULES) {
    let sc = 0;
    for (const w of rule.words) {
      const c = tf.get(w);
      if (c) sc += Math.log1p(c);
    }
    if (sc > bestSubScore && sc >= 1.2) {
      bestSubScore = sc;
      bestSubTag = rule.tag;
    }
  }

  let fmtTag = 'fmt/consulta';
  if (chat.codeBlocks >= 2 || /\b(arquitectura|schema|monorepo|pipeline|diseno de sistema)\b/.test(fullNorm)) {
    fmtTag = chat.codeBlocks >= 3 ? 'fmt/codigo' : 'fmt/arquitectura';
  } else if (/\b(compar|vs\b|versus|diferencia entre|ventajas y desventajas)\b/.test(fullNorm)) {
    fmtTag = 'fmt/comparativa';
  } else if (/\b(decisi|elegir|conviene|estrategia|plan de accion)\b/.test(fullNorm)) {
    fmtTag = 'fmt/decision';
  } else if (/\b(guia|tutorial|paso a paso|como hacer|checklist)\b/.test(fullNorm)) {
    fmtTag = 'fmt/guia';
  } else if (chat.wordCount >= 1200) {
    fmtTag = 'fmt/analisis';
  }

  const matchedEntities = [];
  for (const ent of compiledAliases.entities) {
    if (ent.regexes.some((rx) => rx.test(fullNorm))) {
      matchedEntities.push(ent);
    }
  }

  const matchedConcepts = [];
  for (const con of compiledAliases.concepts) {
    let hits = 0;
    for (const rx of con.regexes) if (rx.test(fullNorm)) hits++;
    if (hits > 0) matchedConcepts.push({ ...con, hits, isPillar: true });
  }
  matchedConcepts.sort((a, b) => b.hits - a.hits);

  const tags = [];
  const pushTag = (t) => {
    if (t && allowedTagsSet.has(t) && !tags.includes(t) && tags.length < 5) tags.push(t);
  };
  pushTag(`dom/${domain}`);
  if (bestSubTag) { /* subtemas van a tag_candidates en v2 */ }
  if (secondaryDomain) pushTag(`dom/${secondaryDomain}`);
  pushTag(fmtTag);
  pushTag('reg/conversacion');
  if (chat.hasSecretsRedacted) pushTag('estado/archived');

  const topTerms = Array.from(tf.entries())
    .filter(([t, c]) => t.length >= 4 && c >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([t]) => slugSnake(t, 24));

  return {
    domain,
    secondaryDomain,
    bestSubTag,
    confidence,
    tags,
    tagCandidates: topTerms,
    matchedEntities: matchedEntities.slice(0, 6),
    matchedConcepts: matchedConcepts.slice(0, 4),
    minedConcepts: [],
    futureLabels: [],
  };
}

function triageChat(chat, cls) {
  const titleNorm = normalizeAscii(chat.title);
  const firstUserNorm = normalizeAscii(chat.firstUserText);

  const isQuickTranslationOrGreeting =
    chat.messageCount <= 2 &&
    chat.wordCount < 190 &&
    /^(traduce|traduc|translate|corrige|hola|buenos dias|buenas tardes|que significa|cuanto es)\b/.test(firstUserNorm);

  if (chat.wordCount < 85 || (chat.messageCount <= 2 && chat.wordCount < 145) || isQuickTranslationOrGreeting) {
    return { level: 0, reason: isQuickTranslationOrGreeting ? 'traduccion_o_saludo_efimero' : 'consulta_efimera_corta' };
  }

  const isDense =
    chat.wordCount >= 850 ||
    chat.messageCount >= 10 ||
    (chat.codeBlocks >= 2 && chat.wordCount >= 420) ||
    (cls.matchedConcepts.length >= 2 && chat.wordCount >= 420) ||
    /\b(arquitectura|estrategia|sistema|modelo|diseno|proyecto|plan|analisis|sintesis|comparativa)\b/.test(titleNorm);

  if (isDense) return { level: 2, reason: 'conocimiento_denso_destilable' };
  return { level: 1, reason: 'evidencia_util_archivada' };
}

function pickStratifiedPilot(allChats, k) {
  if (allChats.length <= k) return allChats;
  const sorted = [...allChats].sort((a, b) => a.createTime - b.createTime || a.id.localeCompare(b.id));
  const picked = [];
  const step = sorted.length / k;
  for (let i = 0; i < k; i++) {
    picked.push(sorted[Math.min(sorted.length - 1, Math.floor(i * step))]);
  }
  return picked;
}

function splitMessagesIntoParts(messages) {
  const parts = [];
  let cur = [];
  let curWords = 0;
  for (const m of messages) {
    const w = m.text.split(/\s+/).filter(Boolean).length;
    if (cur.length > 0 && curWords + w > MAX_WORDS_PER_PART) {
      parts.push({ messages: cur, wordCount: curWords });
      cur = [];
      curWords = 0;
    }
    cur.push(m);
    curWords += w;
  }
  if (cur.length > 0) parts.push({ messages: cur, wordCount: curWords });
  return parts;
}

function buildFtsAndGraphOutputs(vaultDir, indexedRecords, futureConcepts) {
  const indexDir = path.join(vaultDir, '00_Meta', 'index');
  fs.mkdirSync(indexDir, { recursive: true });

  const dbPath = path.join(indexDir, 'vault_fts.sqlite');
  if (fs.existsSync(dbPath)) fs.rmSync(dbPath, { force: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE notes (
      uid TEXT PRIMARY KEY,
      class TEXT NOT NULL,
      title TEXT NOT NULL,
      domain TEXT NOT NULL,
      status TEXT NOT NULL,
      confidence TEXT NOT NULL,
      rel_path TEXT NOT NULL,
      created TEXT NOT NULL,
      updated TEXT NOT NULL,
      word_count INTEGER NOT NULL,
      source_sha256 TEXT NOT NULL,
      tags_json TEXT NOT NULL
    );
    CREATE TABLE edges (
      source_uid TEXT NOT NULL,
      target_title TEXT NOT NULL,
      predicate TEXT NOT NULL,
      weight REAL NOT NULL
    );
    CREATE INDEX idx_edges_src ON edges(source_uid);
    CREATE INDEX idx_edges_pred ON edges(predicate);
    CREATE VIRTUAL TABLE notes_fts USING fts5(
      uid UNINDEXED,
      title,
      class,
      domain,
      tags,
      body,
      tokenize = 'unicode61 remove_diacritics 2'
    );
  `);

  const insNote = db.prepare(`INSERT INTO notes VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
  const insFts = db.prepare(`INSERT INTO notes_fts VALUES (?,?,?,?,?,?)`);
  const insEdge = db.prepare(`INSERT INTO edges VALUES (?,?,?,?)`);

  db.exec('BEGIN');
  try {
    for (const r of indexedRecords) {
      insNote.run(
        r.uid, r.class, r.title, r.domain, r.status, r.confidence,
        r.relPath, r.created, r.updated, r.wordCount, r.sourceSha256, JSON.stringify(r.tags),
      );
      insFts.run(r.uid, r.title, r.class, r.domain, r.tags.join(' '), r.ftsBody);
      for (const e of r.edges) {
        insEdge.run(r.uid, e.targetTitle, e.predicate, e.weight);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  db.exec('PRAGMA optimize;');
  db.close();

  const titleToUid = new Map(indexedRecords.map((r) => [r.basename.toLowerCase(), r.uid]));
  const nodes = indexedRecords.map((r) => ({
    id: r.uid,
    label: r.title,
    class: r.class,
    domain: r.domain,
    tags: r.tags,
    created: r.created,
    updated: r.updated,
    wordCount: r.wordCount,
    infoDensity: Number(Math.min(1, Math.log1p(r.wordCount) / Math.log1p(5000)).toFixed(3)),
    isFuture: false,
  }));

  const seenFut = new Set();
  for (const fut of futureConcepts) {
    const id = `future:${slugSnake(fut)}`;
    if (seenFut.has(id)) continue;
    seenFut.add(id);
    nodes.push({
      id,
      label: `? ${fut}`,
      class: 'future_concept',
      domain: 'referencia_general',
      tags: ['estado/pendiente'],
      infoDensity: 0.12,
      isFuture: true,
    });
  }

  const edges = [];
  const seenEdge = new Set();
  for (const r of indexedRecords) {
    for (const e of r.edges) {
      const targetUid = titleToUid.get(e.targetTitle.toLowerCase());
      if (!targetUid || targetUid === r.uid) continue;
      const key = `${r.uid}|${targetUid}|${e.predicate}`;
      if (seenEdge.has(key)) continue;
      seenEdge.add(key);
      edges.push({
        source: r.uid,
        target: targetUid,
        predicate: e.predicate,
        weight: e.weight,
      });
    }
  }

  fs.writeFileSync(
    path.join(indexDir, 'indice.json'),
    JSON.stringify({
      schema_version: 2,
      generated_at: new Date().toISOString(),
      node_count: nodes.length,
      edge_count: edges.length,
      nodes,
      edges,
    }),
    'utf8',
  );

  return { nodeCount: nodes.length, edgeCount: edges.length };
}

function main() {
  const t0 = Date.now();
  const args = parseArgs(process.argv);

  const taxonomy = loadJson(path.join(__dirname, '../../schema/tags-v2.json'));
  const aliasesV2 = loadJson(path.join(__dirname, '../../schema/aliases-v2.json'));
  const aliasesLegacy = loadJson(path.join(__dirname, 'taxonomy', 'aliases.json'));
  const aliasesDict = {
    ...aliasesLegacy,
    entities: aliasesV2.entities,
    concepts: aliasesLegacy.concepts,
    schema_version: 2,
  };
  const allowedTagsSet = new Set(taxonomy.tags);
  const compiledAliases = compileAliasMatchers(aliasesDict);

  bootstrapMetaFolder(args.vault, taxonomy, aliasesDict);

  const manifestPath = path.join(args.vault, '00_Meta', 'manifests', 'ingest_manifest.json');
  const manifest = loadIngestManifest(manifestPath);

  const shardFiles = fs
    .readdirSync(args.input)
    .filter((f) => /^conversations-\d+\.json$/i.test(f))
    .sort();

  const allRaw = [];
  for (const shard of shardFiles) {
    const arr = JSON.parse(fs.readFileSync(path.join(args.input, shard), 'utf8'));
    for (const c of arr) {
      const messages = extractActiveThread(c);
      if (messages.length === 0) continue;
      const id = String(c.conversation_id || c.id || sha256Hex(`${shard}:${c.title}:${c.create_time}`).slice(0, 16));
      const createTime = Math.floor(Number(c.create_time) || 0);
      const updateTime = Math.max(createTime, Math.floor(Number(c.update_time) || createTime));
      const rawTitle = sanitizeFilePart(c.title || messages[0].text.slice(0, 64), 76) || 'Conversacion';

      const userPieces = [];
      const assistantPieces = [];
      let wordCount = 0;
      let codeBlocks = 0;
      for (const m of messages) {
        wordCount += m.text.split(/\s+/).filter(Boolean).length;
        codeBlocks += Math.floor(((m.text.match(/```/g) || []).length) / 2);
        if (m.role === 'user') userPieces.push(m.text);
        else assistantPieces.push(m.text);
      }

      const rawFull = `${rawTitle}\n${userPieces.join('\n')}\n${assistantPieces.join('\n')}`;
      const sourceSha = sha256Hex(`${id}|${updateTime}|${messages.length}|${wordCount}`);

      allRaw.push({
        id,
        shortId: sha256Hex(id).slice(0, 6),
        sourceSha,
        title: rawTitle,
        createTime,
        updateTime,
        createdDate: isoDate(createTime),
        updatedDate: isoDate(updateTime),
        messages,
        messageCount: messages.length,
        wordCount,
        codeBlocks,
        firstUserText: userPieces[0] || messages[0].text,
        userSample: userPieces.join('\n').slice(0, 10000),
        assistantSample: assistantPieces.join('\n').slice(0, 10000),
        rawFull,
      });
    }
  }

  let selected = allRaw;
  let runLabel = 'completo';
  if (args.pilot > 0) {
    selected = pickStratifiedPilot(allRaw, args.pilot);
    runLabel = `piloto_${args.pilot}`;
  } else if (args.limit > 0) {
    selected = allRaw.slice(args.offset, args.offset + args.limit);
    runLabel = `lote_${args.offset}_${args.offset + selected.length}`;
  }

  const todayIso = new Date().toISOString().slice(0, 10);
  const triageStats = { level0_skipped: 0, level1_archived: 0, level2_extracted: 0 };
  const writeStats = { created: 0, updated: 0, unchanged: 0, preserved_human: 0 };
  const privacyStats = { chatsWithFindings: 0, secretsRedacted: 0, aggregateCounts: {} };

  const activeChats = [];
  const conceptRegistry = new Map();
  const entityRegistry = new Map();
  const domainChats = new Map();
  const indexedRecords = [];
  const batchRequests = [];
  const usedBasenames = new Set();

  const reserveUniqueBasename = (base) => {
    let candidate = base;
    let n = 2;
    while (usedBasenames.has(candidate.toLowerCase())) {
      candidate = `${base}_${n++}`;
    }
    usedBasenames.add(candidate.toLowerCase());
    return candidate;
  };

  // Paso 1: Privacidad, clasificación base y triaje 3 niveles
  for (const chat of selected) {
    const priv = scanText(chat.rawFull);
    if (priv.hasFindings) {
      privacyStats.chatsWithFindings++;
      for (const [k, v] of Object.entries(priv.counts)) {
        privacyStats.aggregateCounts[k] = (privacyStats.aggregateCounts[k] ?? 0) + v;
      }
    }

    let redactedCount = 0;
    const cleanedMessages = [];
    for (const m of chat.messages) {
      const r = redactSensitive(m.text, { redactPii: args.redactPii });
      redactedCount += r.redactedCount;
      cleanedMessages.push({ ...m, text: r.text });
    }
    privacyStats.secretsRedacted += redactedCount;
    chat.cleanedMessages = cleanedMessages;
    chat.hasSecretsRedacted = redactedCount > 0;
    chat.excerpt = redactSensitive(chat.firstUserText.replace(/\s+/g, ' ').trim(), { redactPii: true }).text.slice(0, 280);

    const cls = classifyChat(chat, compiledAliases, allowedTagsSet);
    const tri = triageChat(chat, cls);

    if (tri.level === 0) {
      triageStats.level0_skipped++;
      manifest.sources[chat.id] = {
        source_sha256: chat.sourceSha,
        status: 'skipped',
        reason: tri.reason,
        rel_paths: [],
        title: chat.title,
        created: chat.createdDate,
      };
      continue;
    }

    if (tri.level === 1) triageStats.level1_archived++;
    else triageStats.level2_extracted++;

    const [yyyy, mm, dd] = chat.createdDate.split('-');
    const baseUid = `gpt_${yyyy}_${mm}_${dd}_${chat.shortId}`;
    const baseName = reserveUniqueBasename(`chat_${yyyy}_${mm}_${dd}_${slugSnake(chat.title, 34)}_${chat.shortId}`);
    const mocName = `MOC - ${DOMAIN_META[cls.domain]?.label ?? 'Referencia General'}`;

    const entry = {
      ...chat,
      cls,
      triage: tri,
      baseUid,
      baseName,
      mocName,
      yyyy,
      mm,
      partNames: [],
      continuesLinks: [],
      relatedLinks: [],
      projectLinks: [],
    };
    activeChats.push(entry);

    if (!domainChats.has(cls.domain)) domainChats.set(cls.domain, []);
    domainChats.get(cls.domain).push(entry);
  }

  // Paso 2: Minería real TF-IDF + Bigramas de conceptos emergentes + índice invertido
  const { minedConcepts, futureConcepts, docVectors, invertedIndex } = mineCorpusConcepts(
    activeChats,
    aliasesDict,
    { maxMinedConcepts: args.maxConcepts, maxFuture: 65 },
  );

  // Registrar conceptos semilla (pilares) y entidades sobre todos los chats activos (Nivel 1 y 2)
  for (let i = 0; i < activeChats.length; i++) {
    const entry = activeChats[i];
    const isL2 = entry.triage.level === 2;

    for (const con of entry.cls.matchedConcepts) {
      if (!conceptRegistry.has(con.canonical)) {
        conceptRegistry.set(con.canonical, {
          canonical: con.canonical,
          domain: con.domain,
          aliases: con.aliases,
          isPillar: true,
          sources: [],
          entitiesSet: new Set(),
          earliestDate: entry.createdDate,
          latestDate: entry.updatedDate,
          chats: [],
          parentConcept: null,
          relatedConcepts: [],
        });
      }
      const reg = conceptRegistry.get(con.canonical);
      if (isL2 || reg.sources.length < 3) {
        reg.sources.push(entry.baseName);
        reg.chats.push(entry);
      }
      if (entry.createdDate < reg.earliestDate) reg.earliestDate = entry.createdDate;
      if (entry.updatedDate > reg.latestDate) reg.latestDate = entry.updatedDate;
      for (const ent of entry.cls.matchedEntities) reg.entitiesSet.add(ent.canonical);
    }

    for (const ent of entry.cls.matchedEntities) {
      if (!entityRegistry.has(ent.canonical)) {
        entityRegistry.set(ent.canonical, {
          canonical: ent.canonical,
          entity_type: ent.entity_type,
          domain: ent.domain,
          aliases: ent.aliases,
          sources: [],
          conceptsSet: new Set(),
          earliestDate: entry.createdDate,
          latestDate: entry.updatedDate,
          relatedEntities: [],
        });
      }
      const reg = entityRegistry.get(ent.canonical);
      if (isL2 || reg.sources.length < 3) {
        reg.sources.push(entry.baseName);
      }
      if (entry.createdDate < reg.earliestDate) reg.earliestDate = entry.createdDate;
      if (entry.updatedDate > reg.latestDate) reg.latestDate = entry.updatedDate;
      for (const con of entry.cls.matchedConcepts) reg.conceptsSet.add(con.canonical);
    }
  }

  // Registrar conceptos emergentes minados del corpus real (100% grounded)
  const usedConceptLower = new Set(Array.from(conceptRegistry.keys()).map((k) => k.toLowerCase()));
  const usedEntityLower = new Set(Array.from(entityRegistry.keys()).map((k) => k.toLowerCase()));

  for (const mc of minedConcepts) {
    const lk = mc.canonical.toLowerCase();
    if (usedConceptLower.has(lk) || usedEntityLower.has(lk)) continue;
    usedConceptLower.add(lk);

    const sources = [];
    const chats = [];
    const entitiesSet = new Set();
    let earliest = '9999-12-31';
    let latest = '0000-01-01';

    for (const idx of mc.chatIndices) {
      const ch = activeChats[idx];
      if (!ch) continue;
      sources.push(ch.baseName);
      chats.push(ch);
      if (ch.createdDate < earliest) earliest = ch.createdDate;
      if (ch.updatedDate > latest) latest = ch.updatedDate;
      for (const ent of ch.cls.matchedEntities) entitiesSet.add(ent.canonical);
      if (ch.cls.minedConcepts.length < 4) {
        ch.cls.minedConcepts.push(mc.canonical);
      }
    }

    if (sources.length < 3) continue;
    conceptRegistry.set(mc.canonical, {
      canonical: mc.canonical,
      domain: mc.domain,
      aliases: [],
      isPillar: false,
      sources,
      entitiesSet,
      earliestDate: earliest === '9999-12-31' ? todayIso : earliest,
      latestDate: latest === '0000-01-01' ? todayIso : latest,
      chats,
      parentConcept: null,
      relatedConcepts: [],
    });
  }

  // Asociar conceptos futuros [[? ...]] reales a los chats donde emergen
  for (const fc of futureConcepts) {
    for (const idx of fc.chatIndices) {
      const ch = activeChats[idx];
      if (ch && ch.cls.futureLabels.length < 2) {
        ch.cls.futureLabels.push(fc.label);
      }
    }
  }

  // Construir Árbol Jerárquico de Conceptos (MOC -> Pilar -> Subconcepto) + Malla Lateral Ochiai + Enlazado rápido de chats
  buildConceptHierarchyAndMesh(conceptRegistry);
  buildEntityLateralMesh(entityRegistry);
  linkActiveChatsFast(activeChats, docVectors, invertedIndex);

  // Reservar nombres únicos globales (evita colisiones entre clases)
  const existingConcepts = new Set();
  for (const canon of conceptRegistry.keys()) {
    reserveUniqueBasename(canon);
    existingConcepts.add(canon);
  }
  const existingEntities = new Set();
  for (const canon of entityRegistry.keys()) {
    reserveUniqueBasename(canon);
    existingEntities.add(canon);
  }
  const existingMocs = new Set();
  for (const dom of domainChats.keys()) {
    const mocName = `MOC - ${DOMAIN_META[dom]?.label ?? 'Referencia General'}`;
    reserveUniqueBasename(mocName);
    existingMocs.add(mocName);
  }

  // Detectar Proyectos coherentes (pilares o subconceptos con >= 4 chats densos Nivel 2)
  const projectsList = [];
  const minProjectChats = activeChats.length >= 400 ? 6 : 3;
  const projectCandidates = Array.from(conceptRegistry.values())
    .filter((reg) => reg.chats.filter((c) => c.triage.level === 2).length >= minProjectChats)
    .sort((a, b) => b.chats.length - a.chats.length)
    .slice(0, 26);

  for (const reg of projectCandidates) {
    const l2Chats = reg.chats
      .filter((c) => c.triage.level === 2)
      .sort((a, b) => b.wordCount - a.wordCount)
      .slice(0, 14);
    const prjName = reserveUniqueBasename(`Proyecto - ${reg.canonical}`);
    const prjUid = `prj_${slugSnake(reg.canonical, 32)}`;
    const prjObj = {
      uid: prjUid,
      name: prjName,
      title: prjName,
      domain: reg.domain,
      concept: reg.canonical,
      chats: l2Chats,
      entities: Array.from(reg.entitiesSet).filter((e) => existingEntities.has(e)).slice(0, 6),
      earliestDate: reg.earliestDate,
      latestDate: reg.latestDate,
    };
    projectsList.push(prjObj);
    for (const ch of l2Chats) {
      if (!ch.projectLinks.includes(`[[${prjName}]]`) && ch.projectLinks.length < 2) {
        ch.projectLinks.push(`[[${prjName}]]`);
      }
    }
  }

  // Paso 3: Escribir 90_Fuentes/gpt/YYYY/MM/ (dividiendo chats > 15,000 palabras)
  for (const ch of activeChats) {
    const parts = splitMessagesIntoParts(ch.cleanedMessages);
    const relPaths = [];
    let prevPartName = null;

    for (let pIdx = 0; pIdx < parts.length; pIdx++) {
      const part = parts[pIdx];
      const isMulti = parts.length > 1;
      const partSuffix = isMulti && pIdx > 0 ? `_p${pIdx + 1}` : '';
      const partName = pIdx === 0 ? ch.baseName : reserveUniqueBasename(`${ch.baseName}${partSuffix}`);
      const partUid = pIdx === 0 ? ch.baseUid : `${ch.baseUid}_p${pIdx + 1}`;
      ch.partNames.push(partName);

      const relPath = path.posix.join('90_Fuentes', 'gpt', ch.yyyy, ch.mm, `${partName}.md`);
      relPaths.push(relPath);

      const allConNames = Array.from(
        new Set([
          ...ch.cls.matchedConcepts.map((c) => c.canonical),
          ...ch.cls.minedConcepts,
        ]),
      )
        .filter((name) => existingConcepts.has(name))
        .slice(0, 6);

      const conceptLinks = allConNames.map((name) => `[[${name}]]`);
      const entityLinks = ch.cls.matchedEntities
        .filter((e) => existingEntities.has(e.canonical))
        .map((e) => `[[${e.canonical}]]`);
      const continues = prevPartName ? [`[[${prevPartName}]]`] : ch.continuesLinks;

      const meta = {
        schema_version: 2,
        uid: partUid,
        class: 'source',
        title: isMulti ? `${ch.title} (Parte ${pIdx + 1}/${parts.length})` : ch.title,
        aliases: [],
        created: ch.createdDate,
        updated: ch.updatedDate >= ch.createdDate ? ch.updatedDate : ch.createdDate,
        status: ch.triage.level === 2 ? 'curated' : 'archived',
        confidence: ch.cls.confidence,
        domain: ch.cls.domain,
        tags: ch.cls.tags,
        tag_candidates: ch.cls.tagCandidates,
        parent: [`[[${ch.mocName}]]`],
        concepts: conceptLinks,
        entities: entityLinks,
        project: ch.projectLinks,
        related: ch.relatedLinks,
        continues,
        contradicts: [],
        source_platform: 'chatgpt',
        source_id: ch.id,
        source_sha256: ch.sourceSha,
        human_edited: false,
        word_count: part.wordCount,
        message_count: part.messages.length,
        triage_level: ch.triage.level,
      };

      const bodyLines = [
        `# ${meta.title}`,
        '',
        `> **Resumen ejecutivo (extracto inicial):** ${escapeRawWikilinks(ch.excerpt)}`,
        '',
      ];
      if (pIdx === 0 && ch.cls.futureLabels.length > 0) {
        bodyLines.push(`**Conceptos emergentes:** ${ch.cls.futureLabels.map((f) => `[[? ${f}]]`).join(' · ')}`, '');
      }
      bodyLines.push('## Registro de evidencia (solo lectura)', '');
      for (const m of part.messages) {
        bodyLines.push(m.role === 'user' ? '### Usuario' : '### Asistente', '');
        bodyLines.push(escapeRawWikilinks(m.text), '');
      }

      const st = writeProtectedNote(manifest, args.vault, relPath, meta, bodyLines.join('\n'), ch.updateTime);
      writeStats[st] = (writeStats[st] ?? 0) + 1;

      const edges = [
        { targetTitle: ch.mocName, predicate: 'parent', weight: 0.42 },
        ...conceptLinks.map((l) => ({ targetTitle: l.slice(2, -2), predicate: 'concepts', weight: 0.72 })),
        ...entityLinks.map((l) => ({ targetTitle: l.slice(2, -2), predicate: 'entities', weight: 0.56 })),
        ...ch.projectLinks.map((l) => ({ targetTitle: l.slice(2, -2), predicate: 'project', weight: 0.78 })),
        ...continues.map((l) => ({ targetTitle: l.slice(2, -2), predicate: 'continues', weight: 0.86 })),
        ...ch.relatedLinks.map((l) => ({ targetTitle: l.slice(2, -2), predicate: 'related', weight: 0.50 })),
      ];

      indexedRecords.push({
        uid: partUid,
        basename: partName,
        class: 'source',
        title: meta.title,
        domain: meta.domain,
        status: meta.status,
        confidence: meta.confidence,
        relPath,
        created: meta.created,
        updated: meta.updated,
        wordCount: meta.word_count,
        sourceSha256: meta.source_sha256,
        tags: meta.tags,
        edges,
        ftsBody: part.messages.map((m) => m.text).join('\n').slice(0, 80000),
      });

      prevPartName = partName;
    }

    manifest.sources[ch.id] = {
      source_sha256: ch.sourceSha,
      status: ch.triage.level === 2 ? 'extracted' : 'archived',
      reason: ch.triage.reason,
      rel_paths: relPaths,
      title: ch.title,
      created: ch.createdDate,
    };

    batchRequests.push(
      JSON.stringify({
        custom_id: `enrich::${ch.baseUid}`,
        schema_target: 'ontology-v2',
        allowed_domains: taxonomy.domains,
        allowed_tags: taxonomy.tags,
        input: {
          uid: ch.baseUid,
          title: ch.title,
          created: ch.createdDate,
          current_domain: ch.cls.domain,
          current_tags: ch.cls.tags,
          excerpt: ch.excerpt,
          word_count: ch.wordCount,
        },
      }),
    );
  }

  // Paso 4: Escribir 20_Conceptos/ (árbol jerárquico + malla lateral Ochiai)
  const conceptLinksByDomain = new Map();
  let hierarchyEdgesCount = 0;
  let lateralConceptEdgesCount = 0;

  for (const [canon, reg] of conceptRegistry.entries()) {
    const uid = `con_${slugSnake(canon, 36)}`;
    const relPath = path.posix.join('20_Conceptos', `${canon}.md`);
    const mocName = `MOC - ${DOMAIN_META[reg.domain]?.label ?? 'Referencia General'}`;

    const parentList = [];
    if (reg.parentConcept && existingConcepts.has(reg.parentConcept)) {
      parentList.push(`[[${reg.parentConcept}]]`);
      hierarchyEdgesCount++;
    } else if (existingMocs.has(mocName)) {
      parentList.push(`[[${mocName}]]`);
    }

    const relatedLinks = (reg.relatedConcepts ?? [])
      .filter((r) => existingConcepts.has(r.canonical))
      .map((r) => `[[${r.canonical}]]`);
    lateralConceptEdgesCount += relatedLinks.length;

    const uniqSources = Array.from(new Set(reg.sources)).slice(0, 28).map((s) => `[[${s}]]`);
    const entLinks = Array.from(reg.entitiesSet).filter((e) => existingEntities.has(e)).slice(0, 10).map((e) => `[[${e}]]`);
    const prjLinks = projectsList.filter((p) => p.concept === canon).map((p) => `[[${p.name}]]`);
    const created = reg.earliestDate;
    const updated = reg.latestDate >= created ? reg.latestDate : created;
    const srcSha = sha256Hex(uniqSources.join('|'));

    const tags = [`dom/${reg.domain}`, 'fmt/concepto', 'estado/curated'].filter((t) => allowedTagsSet.has(t));
    const body = [
      `# ${canon}`,
      '',
      `Concepto atómico (${reg.isPillar ? 'pilar canónico' : 'emergente del corpus'}) respaldado por **${reg.sources.length}** conversaciones reales.`,
      '',
      ...(parentList.length ? [`- **Jerarquía (padre):** ${parentList.join(', ')}`] : []),
      ...(relatedLinks.length ? [`- **Conceptos co-ocurrentes:** ${relatedLinks.join(' · ')}`] : []),
      '',
      '## Evidencia principal',
      ...uniqSources.slice(0, 14).map((s) => `- ${s}`),
      '',
    ].join('\n');

    const meta = {
      schema_version: 2,
      uid,
      class: 'concept',
      title: canon,
      aliases: (reg.aliases ?? []).filter((a) => normalizeAscii(a) !== normalizeAscii(canon)).slice(0, 8),
      created,
      updated,
      status: reg.isPillar ? 'evergreen' : 'curated',
      confidence: reg.isPillar ? 'high' : 'medium',
      domain: reg.domain,
      tags,
      tag_candidates: [],
      parent: parentList,
      related: relatedLinks,
      sources: uniqSources,
      entities: entLinks,
      project: prjLinks,
      contradicts: [],
      source_sha256: srcSha,
      human_edited: false,
      word_count: body.split(/\s+/).filter(Boolean).length,
    };

    const st = writeProtectedNote(manifest, args.vault, relPath, meta, body, 0);
    writeStats[st] = (writeStats[st] ?? 0) + 1;

    if (!conceptLinksByDomain.has(reg.domain)) conceptLinksByDomain.set(reg.domain, []);
    conceptLinksByDomain.get(reg.domain).push(`[[${canon}]]`);

    indexedRecords.push({
      uid,
      basename: canon,
      class: 'concept',
      title: canon,
      domain: reg.domain,
      status: meta.status,
      confidence: meta.confidence,
      relPath,
      created,
      updated,
      wordCount: meta.word_count,
      sourceSha256: srcSha,
      tags,
      edges: [
        ...parentList.map((l) => ({ targetTitle: l.slice(2, -2), predicate: 'parent', weight: 0.82 })),
        ...relatedLinks.map((l) => ({ targetTitle: l.slice(2, -2), predicate: 'related', weight: 0.72 })),
        ...uniqSources.map((l) => ({ targetTitle: l.slice(2, -2), predicate: 'sources', weight: 0.62 })),
        ...entLinks.map((l) => ({ targetTitle: l.slice(2, -2), predicate: 'entities', weight: 0.60 })),
        ...prjLinks.map((l) => ({ targetTitle: l.slice(2, -2), predicate: 'project', weight: 0.80 })),
      ],
      ftsBody: `${canon} ${meta.aliases.join(' ')} ${body}`,
    });
  }

  // Paso 5: Escribir 30_Entidades/
  const entityLinksByDomain = new Map();
  for (const [canon, reg] of entityRegistry.entries()) {
    const uid = `ent_${slugSnake(canon, 36)}`;
    const relPath = path.posix.join('30_Entidades', `${canon}.md`);
    const mocName = `MOC - ${DOMAIN_META[reg.domain]?.label ?? 'Referencia General'}`;
    const validParent = existingMocs.has(mocName) ? [`[[${mocName}]]`] : [];
    const uniqSources = Array.from(new Set(reg.sources)).slice(0, 24).map((s) => `[[${s}]]`);
    const conLinks = Array.from(reg.conceptsSet).filter((c) => existingConcepts.has(c)).slice(0, 12).map((c) => `[[${c}]]`);
    const relEntLinks = (reg.relatedEntities ?? []).filter((r) => existingEntities.has(r.canonical)).map((r) => `[[${r.canonical}]]`);
    const prjLinks = projectsList.filter((p) => p.entities.includes(canon)).map((p) => `[[${p.name}]]`);
    const created = reg.earliestDate;
    const updated = reg.latestDate >= created ? reg.latestDate : created;
    const srcSha = sha256Hex(uniqSources.join('|'));

    const tags = [`dom/${reg.domain}`, 'fmt/entidad', 'estado/curated'].filter((t) => allowedTagsSet.has(t));
    const body = [
      `# ${canon}`,
      '',
      `Entidad tipada (**${reg.entity_type}**) referenciada en **${reg.sources.length}** conversaciones reales.`,
      '',
      ...(relEntLinks.length ? [`- **Entidades co-ocurrentes:** ${relEntLinks.join(' · ')}`, ''] : []),
      '## Apariciones destacadas',
      ...uniqSources.slice(0, 12).map((s) => `- ${s}`),
      '',
    ].join('\n');

    const meta = {
      schema_version: 2,
      uid,
      class: 'entity',
      title: canon,
      entity_type: reg.entity_type,
      aliases: reg.aliases.filter((a) => normalizeAscii(a) !== normalizeAscii(canon)).slice(0, 8),
      created,
      updated,
      status: 'curated',
      confidence: 'high',
      domain: reg.domain,
      tags,
      tag_candidates: [],
      parent: validParent,
      concepts: conLinks,
      related: relEntLinks,
      sources: uniqSources,
      project: prjLinks,
      source_sha256: srcSha,
      human_edited: false,
      word_count: body.split(/\s+/).filter(Boolean).length,
    };

    const st = writeProtectedNote(manifest, args.vault, relPath, meta, body, 0);
    writeStats[st] = (writeStats[st] ?? 0) + 1;

    if (!entityLinksByDomain.has(reg.domain)) entityLinksByDomain.set(reg.domain, []);
    entityLinksByDomain.get(reg.domain).push(`[[${canon}]]`);

    indexedRecords.push({
      uid,
      basename: canon,
      class: 'entity',
      title: canon,
      domain: reg.domain,
      status: meta.status,
      confidence: meta.confidence,
      relPath,
      created,
      updated,
      wordCount: meta.word_count,
      sourceSha256: srcSha,
      tags,
      edges: [
        ...validParent.map((l) => ({ targetTitle: l.slice(2, -2), predicate: 'parent', weight: 0.65 })),
        ...conLinks.map((l) => ({ targetTitle: l.slice(2, -2), predicate: 'concepts', weight: 0.62 })),
        ...relEntLinks.map((l) => ({ targetTitle: l.slice(2, -2), predicate: 'related', weight: 0.68 })),
        ...uniqSources.map((l) => ({ targetTitle: l.slice(2, -2), predicate: 'sources', weight: 0.50 })),
      ],
      ftsBody: `${canon} ${reg.entity_type} ${meta.aliases.join(' ')} ${body}`,
    });
  }

  // Paso 6: Escribir 40_Proyectos/
  const projectLinksByDomain = new Map();
  for (const prj of projectsList) {
    const relPath = path.posix.join('40_Proyectos', `${prj.name}.md`);
    const mocName = `MOC - ${DOMAIN_META[prj.domain]?.label ?? 'Referencia General'}`;
    const validParent = existingMocs.has(mocName) ? [`[[${mocName}]]`] : [];
    const uniqSources = Array.from(new Set(prj.chats.map((c) => c.baseName))).map((s) => `[[${s}]]`);
    const entLinks = prj.entities.map((e) => `[[${e}]]`);
    const created = prj.earliestDate;
    const updated = prj.latestDate >= created ? prj.latestDate : created;
    const srcSha = sha256Hex(uniqSources.join('|'));

    const tags = [`dom/${prj.domain}`, 'fmt/proyecto', 'estado/pendiente'].filter((t) => allowedTagsSet.has(t));
    const body = [
      `# ${prj.title}`,
      '',
      `Iniciativa consolidada alrededor de [[${prj.concept}]] con **${uniqSources.length}** sesiones densas.`,
      '',
      '## Sesiones y evidencia',
      ...uniqSources.map((s) => `- ${s}`),
      '',
    ].join('\n');

    const meta = {
      schema_version: 2,
      uid: prj.uid,
      class: 'project',
      title: prj.title,
      aliases: [],
      created,
      updated,
      status: 'curated',
      confidence: 'medium',
      domain: prj.domain,
      tags,
      tag_candidates: [],
      parent: validParent,
      concepts: [`[[${prj.concept}]]`],
      entities: entLinks,
      sources: uniqSources,
      related: [],
      source_sha256: srcSha,
      human_edited: false,
      word_count: body.split(/\s+/).filter(Boolean).length,
    };

    const st = writeProtectedNote(manifest, args.vault, relPath, meta, body, 0);
    writeStats[st] = (writeStats[st] ?? 0) + 1;

    if (!projectLinksByDomain.has(prj.domain)) projectLinksByDomain.set(prj.domain, []);
    projectLinksByDomain.get(prj.domain).push(`[[${prj.name}]]`);

    indexedRecords.push({
      uid: prj.uid,
      basename: prj.name,
      class: 'project',
      title: prj.title,
      domain: prj.domain,
      status: meta.status,
      confidence: meta.confidence,
      relPath,
      created,
      updated,
      wordCount: meta.word_count,
      sourceSha256: srcSha,
      tags,
      edges: [
        ...validParent.map((l) => ({ targetTitle: l.slice(2, -2), predicate: 'parent', weight: 0.72 })),
        { targetTitle: prj.concept, predicate: 'concepts', weight: 0.85 },
        ...entLinks.map((l) => ({ targetTitle: l.slice(2, -2), predicate: 'entities', weight: 0.60 })),
        ...uniqSources.map((l) => ({ targetTitle: l.slice(2, -2), predicate: 'sources', weight: 0.68 })),
      ],
      ftsBody: `${prj.title} ${body}`,
    });
  }

  // Paso 7: Escribir 50_Sintesis/ (chats más densos de cada dominio, acotado a ~120 en corpus completo)
  const maxSyn = activeChats.length >= 400 ? 120 : 12;
  const denseForSynthesis = activeChats
    .filter((c) => c.triage.level === 2 && c.wordCount >= 1250)
    .sort((a, b) => b.wordCount - a.wordCount)
    .slice(0, maxSyn);

  const synthLinksByDomain = new Map();
  for (const ch of denseForSynthesis) {
    const synName = reserveUniqueBasename(`Síntesis - ${sanitizeFilePart(ch.title, 54)}`);
    const uid = `syn_${slugSnake(ch.title, 28)}_${ch.shortId}`;
    const relPath = path.posix.join('50_Sintesis', `${synName}.md`);
    const allConNames = Array.from(
      new Set([...ch.cls.matchedConcepts.map((c) => c.canonical), ...ch.cls.minedConcepts]),
    )
      .filter((name) => existingConcepts.has(name))
      .slice(0, 6);
    const conceptLinks = allConNames.map((n) => `[[${n}]]`);
    const entityLinks = ch.cls.matchedEntities
      .filter((e) => existingEntities.has(e.canonical))
      .map((e) => `[[${e.canonical}]]`);

    const created = ch.createdDate;
    const updated = ch.updatedDate >= created ? ch.updatedDate : created;
    const tags = [`dom/${ch.cls.domain}`, ch.cls.bestSubTag, 'fmt/sintesis', 'estado/pendiente'].filter(
      (t) => t && allowedTagsSet.has(t),
    );

    const futLine =
      ch.cls.futureLabels.length > 0
        ? `\n## Exploraciones futuras\n${ch.cls.futureLabels.map((f) => `- [[? ${f}]]`).join('\n')}\n`
        : '';

    const body = [
      `# ${synName}`,
      '',
      `> **Síntesis destilada de:** [[${ch.baseName}]] (${ch.wordCount} palabras, ${ch.messageCount} mensajes).`,
      '',
      '## Extracto clave',
      escapeRawWikilinks(ch.excerpt),
      futLine,
    ].join('\n');

    const meta = {
      schema_version: 2,
      uid,
      class: 'synthesis',
      title: synName,
      aliases: [],
      created,
      updated,
      status: 'curated',
      confidence: ch.cls.confidence,
      domain: ch.cls.domain,
      tags,
      tag_candidates: ch.cls.tagCandidates,
      parent: [`[[${ch.mocName}]]`],
      concepts: conceptLinks,
      entities: entityLinks,
      project: ch.projectLinks,
      sources: [`[[${ch.baseName}]]`],
      continues: [],
      contradicts: [],
      source_sha256: ch.sourceSha,
      human_edited: false,
      word_count: body.split(/\s+/).filter(Boolean).length,
    };

    const st = writeProtectedNote(manifest, args.vault, relPath, meta, body, ch.updateTime);
    writeStats[st] = (writeStats[st] ?? 0) + 1;

    if (!synthLinksByDomain.has(ch.cls.domain)) synthLinksByDomain.set(ch.cls.domain, []);
    synthLinksByDomain.get(ch.cls.domain).push(`[[${synName}]]`);

    indexedRecords.push({
      uid,
      basename: synName,
      class: 'synthesis',
      title: synName,
      domain: ch.cls.domain,
      status: meta.status,
      confidence: meta.confidence,
      relPath,
      created,
      updated,
      wordCount: meta.word_count,
      sourceSha256: ch.sourceSha,
      tags,
      edges: [
        { targetTitle: ch.mocName, predicate: 'parent', weight: 0.65 },
        { targetTitle: ch.baseName, predicate: 'sources', weight: 0.85 },
        ...conceptLinks.map((l) => ({ targetTitle: l.slice(2, -2), predicate: 'concepts', weight: 0.78 })),
        ...entityLinks.map((l) => ({ targetTitle: l.slice(2, -2), predicate: 'entities', weight: 0.60 })),
        ...ch.projectLinks.map((l) => ({ targetTitle: l.slice(2, -2), predicate: 'project', weight: 0.75 })),
      ],
      ftsBody: `${synName} ${body}`,
    });
  }

  // Paso 8: Escribir 10_MOCs/
  for (const [dom, chats] of domainChats.entries()) {
    const label = DOMAIN_META[dom]?.label ?? 'Referencia General';
    const mocName = `MOC - ${label}`;
    const uid = `moc_${dom}`;
    const relPath = path.posix.join('10_MOCs', `${mocName}.md`);

    const cLinks = conceptLinksByDomain.get(dom) ?? [];
    const eLinks = entityLinksByDomain.get(dom) ?? [];
    const pLinks = projectLinksByDomain.get(dom) ?? [];
    const sLinks = synthLinksByDomain.get(dom) ?? [];

    const dates = chats.map((c) => c.createdDate).sort();
    const created = dates[0] ?? todayIso;
    const updated = todayIso >= created ? todayIso : created;
    const tags = [`dom/${dom}`, 'fmt/mapa', 'estado/validado'].filter((t) => allowedTagsSet.has(t));

    const body = [
      `# ${mocName}`,
      '',
      `Mapa de contenido híbrido para **${label}** (${chats.length} fuentes archivadas, ${cLinks.length} conceptos, ${eLinks.length} entidades, ${pLinks.length} proyectos, ${sLinks.length} síntesis).`,
      '',
      ...(cLinks.length ? ['## Conceptos', ...cLinks.map((l) => `- ${l}`), ''] : []),
      ...(pLinks.length ? ['## Proyectos', ...pLinks.map((l) => `- ${l}`), ''] : []),
      ...(sLinks.length ? ['## Síntesis destacadas', ...sLinks.map((l) => `- ${l}`), ''] : []),
      ...(eLinks.length ? ['## Entidades', ...eLinks.map((l) => `- ${l}`), ''] : []),
    ].join('\n');

    const meta = {
      schema_version: 2,
      uid,
      class: 'moc',
      title: mocName,
      aliases: [],
      created,
      updated,
      status: 'evergreen',
      confidence: 'high',
      domain: dom,
      tags,
      concepts: cLinks,
      entities: eLinks,
      project: pLinks,
      related: sLinks,
      human_edited: false,
      word_count: body.split(/\s+/).filter(Boolean).length,
    };

    const st = writeProtectedNote(manifest, args.vault, relPath, meta, body, 0);
    writeStats[st] = (writeStats[st] ?? 0) + 1;

    indexedRecords.push({
      uid,
      basename: mocName,
      class: 'moc',
      title: mocName,
      domain: dom,
      status: meta.status,
      confidence: meta.confidence,
      relPath,
      created,
      updated,
      wordCount: meta.word_count,
      sourceSha256: '',
      tags,
      edges: [
        ...cLinks.map((l) => ({ targetTitle: l.slice(2, -2), predicate: 'concepts', weight: 0.70 })),
        ...eLinks.map((l) => ({ targetTitle: l.slice(2, -2), predicate: 'entities', weight: 0.55 })),
        ...pLinks.map((l) => ({ targetTitle: l.slice(2, -2), predicate: 'project', weight: 0.80 })),
        ...sLinks.map((l) => ({ targetTitle: l.slice(2, -2), predicate: 'related', weight: 0.70 })),
      ],
      ftsBody: `${mocName} ${label} ${body}`,
    });
  }

  manifest.updated_at = new Date().toISOString();
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

  const indexDir = path.join(args.vault, '00_Meta', 'index');
  fs.writeFileSync(path.join(indexDir, 'batch_requests.jsonl'), batchRequests.join('\n') + '\n', 'utf8');
  fs.writeFileSync(path.join(indexDir, 'privacy_report.json'), JSON.stringify(privacyStats, null, 2), 'utf8');

  const futurePoolLabels = futureConcepts.map((f) => f.label);
  const graphStats = buildFtsAndGraphOutputs(args.vault, indexedRecords, futurePoolLabels);

  // Ejecutar Fase B: auditor determinista sobre toda la bóveda
  const auditReport = auditVault(args.vault);

  // Árbol de conceptos + Trío operativo en 00_Meta/
  fs.writeFileSync(
    path.join(args.vault, '00_Meta', 'concept_tree.md'),
    renderConceptTreeMarkdown(DOMAIN_META, conceptRegistry, entityRegistry),
    'utf8',
  );

  const indexMd = [
    '# Índice Maestro de la Bóveda (Generado Automáticamente)',
    '',
    `- **Última compilación:** ${new Date().toISOString()} (\`${runLabel}\`)`,
    `- **Notas totales auditadas:** ${auditReport.totalNotes} (Errores de esquema/taxonomía: **${auditReport.errorCount}**)`,
    `- **Triaje:** Nivel 0 omitidos=${triageStats.level0_skipped} · Nivel 1 archivados=${triageStats.level1_archived} · Nivel 2 destilados=${triageStats.level2_extracted}`,
    `- **Árbol de conceptos:** ${conceptRegistry.size} conceptos (${hierarchyEdgesCount} ramas jerárquicas + ${lateralConceptEdgesCount} enlaces laterales Ochiai) · ${entityRegistry.size} entidades`,
    `- **Grafo ligero:** ${graphStats.nodeCount} nodos · ${graphStats.edgeCount} aristas tipadas (\`00_Meta/index/indice.json\`)`,
    `- **Búsqueda FTS5:** \`00_Meta/index/vault_fts.sqlite\``,
    '',
    '## Navegación rápida',
    '- [[00_Meta/concept_tree.md|Árbol Jerárquico de Conceptos]]',
    '- [[00_Meta/hot.md|Contexto Activo Reciente (hot.md)]]',
    '- [[00_Meta/log.md|Bitácora de Auditoría (log.md)]]',
    '- [[00_Meta/bases/Conocimiento_Destilado.base|Base: Conocimiento Destilado]]',
    '- [[00_Meta/bases/Proyectos_y_Sintesis.base|Base: Proyectos y Síntesis]]',
    '- [[00_Meta/bases/Fuentes_GPT.base|Base: Fuentes ChatGPT]]',
    '',
    '## MOCs por Dominio',
    ...Array.from(existingMocs).sort().map((m) => `- [[${m}]]`),
    '',
  ].join('\n');
  fs.writeFileSync(path.join(args.vault, '00_Meta', 'index.md'), indexMd, 'utf8');

  const recentTop = [...activeChats]
    .sort((a, b) => b.updateTime - a.updateTime)
    .slice(0, 20);
  const hotMd = [
    '# Contexto Activo Reciente (`hot.md`)',
    '',
    `Actualizado: ${new Date().toISOString()}`,
    '',
    '## Conversaciones recientes relevantes',
    ...recentTop.map((c) => `- ${c.updatedDate} · **${c.cls.domain}** · [[${c.baseName}]] (${c.wordCount} palabras)`),
    '',
  ].join('\n');
  fs.writeFileSync(path.join(args.vault, '00_Meta', 'hot.md'), hotMd, 'utf8');

  const logPath = path.join(args.vault, '00_Meta', 'log.md');
  if (!fs.existsSync(logPath)) {
    fs.writeFileSync(logPath, '# Bitácora de Auditoría e Ingestas (Append-Only)\n\n', 'utf8');
  }
  const logEntry = [
    `## ${new Date().toISOString()} — Corrida \`${runLabel}\``,
    `- **Chats evaluados:** ${selected.length} (Nivel 0 skipped: ${triageStats.level0_skipped}, Nivel 1 archived: ${triageStats.level1_archived}, Nivel 2 extracted: ${triageStats.level2_extracted})`,
    `- **Notas escritas:** created=${writeStats.created}, updated=${writeStats.updated}, unchanged=${writeStats.unchanged}, preserved_human=${writeStats.preserved_human}`,
    `- **Árbol de conceptos:** ${conceptRegistry.size} conceptos (${hierarchyEdgesCount} jerárquicos, ${lateralConceptEdgesCount} laterales Ochiai) · ${entityRegistry.size} entidades · ${projectsList.length} proyectos · ${denseForSynthesis.length} síntesis`,
    `- **Clases en bóveda:** ${JSON.stringify(auditReport.classCounts)}`,
    `- **Auditoría determinista:** ok=${auditReport.ok}, errores=${auditReport.errorCount}, warnings=${auditReport.warningCount}, huérfanas=${auditReport.links.orphanRatePct}%, enlaces rotos=${auditReport.links.brokenLinks} (${auditReport.elapsedMs} ms)`,
    `- **Privacidad:** chats con hallazgos=${privacyStats.chatsWithFindings}, secretos redactados=${privacyStats.secretsRedacted}, conteos=${JSON.stringify(privacyStats.aggregateCounts)}`,
    '',
  ].join('\n');
  fs.appendFileSync(logPath, logEntry, 'utf8');

  const summary = {
    runLabel,
    elapsedMs: Date.now() - t0,
    evaluatedChats: selected.length,
    triageStats,
    writeStats,
    conceptTree: {
      totalConcepts: conceptRegistry.size,
      pillarConcepts: Array.from(conceptRegistry.values()).filter((c) => c.isPillar).length,
      minedConcepts: Array.from(conceptRegistry.values()).filter((c) => !c.isPillar).length,
      hierarchyParentEdges: hierarchyEdgesCount,
      lateralOchiaiEdges: lateralConceptEdgesCount,
      entities: entityRegistry.size,
      projects: projectsList.length,
      syntheses: denseForSynthesis.length,
      futureConcepts: futurePoolLabels.length,
    },
    graphStats,
    privacyStats,
    auditReport,
  };
  console.log(JSON.stringify(summary, null, 2));
  process.exit(auditReport.ok ? 0 : 1);
}

main();
