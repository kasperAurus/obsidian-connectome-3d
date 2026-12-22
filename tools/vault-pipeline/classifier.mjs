/**
 * Motor offline de clasificación por Clases, extracción TF-IDF bilingüe (ES/EN),
 * generación de tags discriminativos y relaciones tipadas entre conversaciones.
 * 100% local, cero dependencias externas, determinista.
 */

export const CLASS_TAXONOMY = [
  {
    id: 'ingenieria-software',
    folder: '01-Ingenieria-Software',
    label: 'Ingeniería y Software',
    keywords: [
      'codigo', 'programacion', 'javascript', 'typescript', 'python', 'html', 'css', 'react',
      'node', 'nodejs', 'npm', 'git', 'github', 'sql', 'sqlite', 'postgres', 'mysql', 'api',
      'rest', 'graphql', 'docker', 'linux', 'windows', 'powershell', 'bash', 'terminal',
      'servidor', 'server', 'backend', 'frontend', 'webgl', 'webgpu', 'shader', 'glsl',
      'canvas', 'vite', 'esbuild', 'webpack', 'funcion', 'variable', 'clase', 'objeto',
      'array', 'json', 'regex', 'algoritmo', 'compilar', 'error', 'debug', 'bug', 'script',
      'plugin', 'electron', 'swift', 'ios', 'android', 'flutter', 'rust', 'wasm', 'java',
      'csharp', 'dotnet', 'php', 'laravel', 'nextjs', 'tailwind', 'firebase', 'supabase',
      'vercel', 'cloudflare', 'http', 'https', 'cors', 'oauth', 'token', 'database', 'schema',
      'arquitectura', 'monorepo', 'worker', 'async', 'promise', 'testing', 'deploy',
    ],
  },
  {
    id: 'ia-modelos',
    folder: '02-IA-Modelos',
    label: 'IA y Modelos',
    keywords: [
      'inteligencia', 'artificial', 'llm', 'gpt', 'chatgpt', 'openai', 'claude', 'anthropic',
      'gemini', 'deepseek', 'llama', 'mistral', 'ollama', 'prompt', 'prompts', 'prompting',
      'agente', 'agentes', 'agent', 'agents', 'rag', 'embedding', 'embeddings', 'vector',
      'vectores', 'transformer', 'attention', 'finetuning', 'lora', 'dataset', 'entrenamiento',
      'modelo', 'modelos', 'inferencia', 'tokens', 'contexto', 'mcp', 'antigravity', 'cursor',
      'copilot', 'midjourney', 'diffusion', 'imagen', 'whisper', 'tts', 'neuronal', 'neuronales',
      'machine', 'learning', 'pytorch', 'tensorflow', 'huggingface', 'langchain', 'workflow',
      'automatizacion', 'alucinacion', 'benchmark', 'razonamiento', 'multimodal',
    ],
  },
  {
    id: 'ciencia-salud',
    folder: '03-Ciencia-Salud',
    label: 'Ciencia y Salud',
    keywords: [
      'salud', 'medico', 'medicina', 'sintoma', 'sintomas', 'dolor', 'tratamiento', 'diagnostico',
      'medicamento', 'dosis', 'vitamina', 'suplemento', 'nutricion', 'proteina', 'calorias',
      'dieta', 'ayuno', 'sueno', 'insomnio', 'ejercicio', 'musculo', 'hipertrofia', 'cardio',
      'entrenar', 'gimnasio', 'lesion', 'fisioterapia', 'estres', 'ansiedad', 'dopamina',
      'serotonina', 'cortisol', 'cerebro', 'neurociencia', 'sinapsis', 'conectoma', 'biologia',
      'genetica', 'celula', 'quimica', 'fisica', 'cuantica', 'matematica', 'matematicas',
      'ecuacion', 'calculo', 'estadistica', 'probabilidad', 'grafo', 'grafos', 'topologia',
      'termodinamica', 'energia', 'astronomia', 'evolucion', 'psicologia', 'cognitivo',
      'memoria', 'atencion', 'terapia', 'emocional', 'sangre', 'presion', 'corazon',
    ],
  },
  {
    id: 'negocios-finanzas',
    folder: '04-Negocios-Finanzas',
    label: 'Negocios y Finanzas',
    keywords: [
      'negocio', 'negocios', 'empresa', 'startup', 'emprendimiento', 'cliente', 'clientes',
      'venta', 'ventas', 'marketing', 'embudo', 'conversion', 'marca', 'branding', 'producto',
      'precio', 'precios', 'cotizacion', 'presupuesto', 'finanzas', 'inversion', 'invertir',
      'acciones', 'bolsa', 'etf', 'interes', 'credito', 'prestamo', 'hipoteca', 'banco',
      'impuestos', 'sat', 'factura', 'contabilidad', 'flujo', 'efectivo', 'rentabilidad',
      'margen', 'roi', 'kpi', 'metricas', 'estrategia', 'mercado', 'competencia', 'contrato',
      'legal', 'abogado', 'demanda', 'licencia', 'propiedad', 'patente', 'salario', 'sueldo',
      'nomina', 'curriculum', 'entrevista', 'empleo', 'freelance', 'proyecto', 'propuesta',
    ],
  },
  {
    id: 'diseno-creatividad',
    folder: '05-Diseno-Creatividad',
    label: 'Diseño y Creatividad',
    keywords: [
      'diseno', 'ux', 'ui', 'interfaz', 'figma', 'canva', 'photoshop', 'illustrator',
      'blender', 'render', 'iluminacion', 'textura', 'color', 'paleta', 'oklch', 'tipografia',
      'fuente', 'logo', 'logotipo', 'icono', 'animacion', 'motion', 'video', 'edicion',
      'premiere', 'davinci', 'fotografia', 'camara', 'lente', 'composicion', 'audio', 'musica',
      'cancion', 'melodia', 'acordes', 'guitarra', 'piano', 'produccion', 'podcast', 'dibujo',
      'ilustracion', 'estetica', 'minimalista', 'visual', 'visualizacion', 'prototipo',
      'wireframe', 'layout', 'arquitectonico', 'interiorismo', 'moda', 'estilo', 'arte',
    ],
  },
  {
    id: 'educacion-estudio',
    folder: '06-Educacion-Estudio',
    label: 'Educación y Estudio',
    keywords: [
      'estudio', 'estudiar', 'aprender', 'aprendizaje', 'curso', 'clase', 'universidad',
      'examen', 'tarea', 'tesis', 'investigacion', 'articulo', 'paper', 'ensayo', 'bibliografia',
      'cita', 'apa', 'libro', 'libros', 'lectura', 'capitulo', 'resumen', 'explicar',
      'concepto', 'teoria', 'historia', 'filosofia', 'etica', 'logica', 'epistemologia',
      'sociologia', 'economia', 'politica', 'geografia', 'idioma', 'ingles', 'english',
      'gramatica', 'vocabulario', 'pronunciacion', 'traducir', 'traduccion', 'frances',
      'aleman', 'japones', 'pedagogia', 'didactica', 'flashcards', 'anki', 'memorizar',
    ],
  },
  {
    id: 'productividad-sistemas',
    folder: '07-Productividad-Sistemas',
    label: 'Productividad y Sistemas',
    keywords: [
      'obsidian', 'notion', 'zettelkasten', 'pkm', 'boveda', 'vault', 'notas', 'markdown',
      'backlinks', 'moc', 'etiquetas', 'tags', 'habito', 'habitos', 'rutina', 'productividad',
      'enfoque', 'pomodoro', 'agenda', 'calendario', 'horario', 'planificacion', 'planeacion',
      'objetivos', 'metas', 'okr', 'gtd', 'kanban', 'tareas', 'pendientes', 'prioridades',
      'organizacion', 'sistema', 'sistemas', 'flujo', 'proceso', 'procesos', 'checklist',
      'plantilla', 'template', 'diario', 'journal', 'reflexion', 'semanal', 'mensual',
      'gestion', 'tiempo', 'energia', 'disciplina', 'procrastinacion',
    ],
  },
  {
    id: 'escritura-comunicacion',
    folder: '08-Escritura-Comunicacion',
    label: 'Escritura y Comunicación',
    keywords: [
      'redactar', 'redaccion', 'escribir', 'escritura', 'correo', 'email', 'carta', 'mensaje',
      'whatsapp', 'guion', 'script', 'discurso', 'presentacion', 'diapositivas', 'slides',
      'pitch', 'storytelling', 'narrativa', 'novela', 'cuento', 'poema', 'personaje', 'trama',
      'dialogo', 'copywriting', 'titulo', 'titulos', 'post', 'linkedin', 'twitter', 'instagram',
      'youtube', 'newsletter', 'blog', 'boletin', 'comunicacion', 'negociacion', 'persuasion',
      'tono', 'formal', 'informal', 'correccion', 'ortografia', 'estilo', 'sintesis', 'informe',
    ],
  },
  {
    id: 'vida-cotidiana',
    folder: '09-Vida-Cotidiana',
    label: 'Vida Cotidiana y Práctica',
    keywords: [
      'receta', 'recetas', 'cocina', 'cocinar', 'ingredientes', 'comida', 'desayuno', 'cena',
      'restaurante', 'cafe', 'viaje', 'viajes', 'vuelo', 'hotel', 'itinerario', 'ciudad',
      'mapa', 'transporte', 'auto', 'coche', 'carro', 'mantenimiento', 'casa', 'hogar',
      'limpieza', 'reparacion', 'compra', 'compras', 'regalo', 'cumpleanos', 'fiesta',
      'familia', 'pareja', 'amigos', 'mascota', 'perro', 'gato', 'planta', 'jardin',
      'pelicula', 'serie', 'anime', 'videojuego', 'juego', 'deporte', 'futbol', 'clima',
      'tramite', 'pasaporte', 'visa', 'ropa', 'calzado', 'celular', 'iphone', 'laptop',
    ],
  },
  {
    id: 'referencia-general',
    folder: '10-Referencia-General',
    label: 'Referencia General',
    keywords: [],
  },
];

const CLASS_KEYWORD_MAP = new Map();
for (const c of CLASS_TAXONOMY) {
  for (const kw of c.keywords) {
    if (!CLASS_KEYWORD_MAP.has(kw)) CLASS_KEYWORD_MAP.set(kw, []);
    CLASS_KEYWORD_MAP.get(kw).push(c.id);
  }
}

export const CLASS_BY_ID = new Map(CLASS_TAXONOMY.map((c) => [c.id, c]));

const STOPWORDS = new Set([
  // Español común + relleno conversacional
  'que', 'con', 'para', 'por', 'una', 'uno', 'unos', 'unas', 'los', 'las', 'del', 'como',
  'pero', 'mas', 'este', 'esta', 'estos', 'estas', 'ese', 'esa', 'esos', 'esas', 'aqui',
  'alli', 'alla', 'todo', 'toda', 'todos', 'todas', 'muy', 'bien', 'mal', 'ser', 'son',
  'fue', 'era', 'han', 'hay', 'tiene', 'tienen', 'tener', 'hacer', 'hace', 'hacen', 'hecho',
  'puede', 'puedes', 'pueden', 'poder', 'puedo', 'debe', 'debes', 'deben', 'quiero',
  'quieres', 'necesito', 'necesitas', 'usar', 'usa', 'usan', 'usando', 'sin', 'sobre',
  'entre', 'desde', 'hasta', 'donde', 'cuando', 'quien', 'cual', 'cuales', 'porque',
  'aunque', 'sino', 'tambien', 'solo', 'solamente', 'ahora', 'antes', 'despues', 'luego',
  'siempre', 'nunca', 'cada', 'otro', 'otra', 'otros', 'otras', 'mismo', 'misma', 'tanto',
  'mucho', 'mucha', 'muchos', 'muchas', 'poco', 'poca', 'pocos', 'pocas', 'algo', 'nada',
  'algun', 'alguna', 'algunos', 'algunas', 'ningun', 'ninguna', 'ejemplo', 'ejemplos',
  'forma', 'manera', 'parte', 'partes', 'caso', 'casos', 'paso', 'pasos', 'tipo', 'tipos',
  'punto', 'puntos', 'nivel', 'base', 'modo', 'uso', 'dato', 'datos', 'cosa', 'cosas',
  'hola', 'gracias', 'claro', 'bueno', 'perfecto', 'excelente', 'vale', 'dime', 'explica',
  'ayuda', 'ayudame', 'dame', 'crea', 'crear', 'genera', 'generar', 'lista', 'mejor',
  'mejores', 'nuevo', 'nueva', 'nuevos', 'nuevas', 'gran', 'grande', 'grandes', 'primero',
  'primera', 'segundo', 'tercero', 'siguiente', 'anterior', 'final', 'general', 'cualquier',
  'dentro', 'fuera', 'hacia', 'segun', 'durante', 'mediante', 'traves', 'contra', 'bajo',
  'ademas', 'entonces', 'asi', 'esto', 'eso', 'aquello', 'ella', 'ellos', 'ellas', 'nosotros',
  'ustedes', 'usted', 'tengo', 'tienes', 'tenemos', 'estoy', 'estas', 'esta', 'estan',
  'estaba', 'estuvo', 'sera', 'seria', 'sido', 'siendo', 'habia', 'hubo', 'habra', 'ver',
  'ves', 'saber', 'sabes', 'decir', 'dice', 'dijo', 'dar', 'dan', 'ir', 'vas', 'van',
  'voy', 'venir', 'viene', 'salir', 'sale', 'poner', 'pone', 'dejar', 'deja', 'tomar',
  'llevar', 'seguir', 'encontrar', 'llamar', 'pensar', 'parecer', 'quedar', 'hablar',
  'empezar', 'comenzar', 'terminar', 'cambiar', 'mantener', 'obtener', 'incluir', 'permite',
  'permiten', 'funciona', 'funcionan', 'significa', 'importante', 'posible', 'necesario',
  'diferente', 'diferentes', 'similar', 'igual', 'cierto', 'real', 'realmente', 'exacto',
  'correcto', 'simple', 'facil', 'rapido', 'claro', 'directo', 'completo', 'completa',
  'especifico', 'especifica', 'principal', 'principales', 'actual', 'actuales', 'comun',
  'comunes', 'normal', 'habitual', 'mayor', 'menor', 'menos', 'casi', 'apenas', 'quizas',
  'tal', 'vez', 'veces', 'dia', 'dias', 'ano', 'anos', 'mes', 'meses', 'hora', 'horas',
  'vez', 'momento', 'tiempo', 'lugar', 'persona', 'personas', 'gente', 'mundo', 'vida',
  'parte', 'lado', 'medio', 'fin', 'principio', 'resultado', 'resultados', 'opcion',
  'opciones', 'detalle', 'detalles', 'informacion', 'pregunta', 'preguntas', 'respuesta',
  'respuestas', 'texto', 'mensaje', 'mensajes', 'chat', 'conversacion', 'usuario',
  // Inglés común + relleno conversacional
  'the', 'and', 'for', 'that', 'with', 'this', 'from', 'have', 'are', 'was', 'were', 'been',
  'being', 'will', 'would', 'could', 'should', 'can', 'may', 'might', 'must', 'shall',
  'not', 'but', 'what', 'which', 'who', 'whom', 'when', 'where', 'why', 'how', 'all',
  'any', 'both', 'each', 'few', 'more', 'most', 'other', 'some', 'such', 'only', 'own',
  'same', 'than', 'too', 'very', 'just', 'also', 'into', 'over', 'after', 'before', 'above',
  'below', 'between', 'under', 'again', 'further', 'then', 'once', 'here', 'there', 'about',
  'out', 'off', 'down', 'your', 'you', 'they', 'them', 'their', 'our', 'ours', 'his', 'her',
  'its', 'she', 'him', 'use', 'using', 'used', 'make', 'made', 'like', 'want', 'need',
  'help', 'please', 'thanks', 'thank', 'sure', 'yes', 'okay', 'well', 'now', 'get', 'got',
  'give', 'take', 'know', 'think', 'see', 'look', 'come', 'good', 'best', 'better', 'new',
  'first', 'last', 'long', 'great', 'little', 'right', 'high', 'small', 'large', 'next',
  'early', 'different', 'important', 'example', 'examples', 'step', 'steps', 'way', 'ways',
  'part', 'case', 'point', 'time', 'year', 'years', 'work', 'thing', 'things', 'file',
  'files', 'line', 'lines', 'name', 'value', 'type', 'list', 'item', 'items', 'note',
  'notes', 'text', 'user', 'assistant', 'system', 'content', 'message', 'messages',
  'true', 'false', 'null', 'undefined', 'return', 'const', 'let', 'var', 'import', 'export',
  'http', 'https', 'www', 'com', 'org', 'net', 'html', 'span', 'div', 'style', 'class',
]);

export function normalizeAscii(raw) {
  return raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

export function tokenizeText(raw) {
  if (!raw) return [];
  const norm = normalizeAscii(raw);
  const matches = norm.match(/[a-z][a-z0-9_-]{2,26}/g);
  if (!matches) return [];
  const out = [];
  for (let i = 0; i < matches.length; i++) {
    const t = matches[i].replace(/^[-_]+|[-_]+$/g, '');
    if (t.length < 3 || t.length > 26) continue;
    if (/^\d+$/.test(t)) continue;
    if (STOPWORDS.has(t)) continue;
    out.push(t);
  }
  return out;
}

export function slugifyTag(term) {
  return normalizeAscii(term)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
}

export function capitalizeTerm(term) {
  if (!term) return '';
  return term
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => (w.length <= 3 && /^(ia|ai|ui|ux|sql|api|rag|llm|pkm|moc|gpu|cpu|ios|css|git|pdf|seo|roi|kpi|okr|etf|sat|apa|tts)$/i.test(w)
      ? w.toUpperCase()
      : w[0].toUpperCase() + w.slice(1)))
    .join(' ');
}

/**
 * Ejecuta TF-IDF + clasificación + extracción de tags + relaciones tipadas
 * sobre todo el corpus de conversaciones en memoria.
 */
export function analyzeCorpus(conversations) {
  const N = conversations.length;
  const docTfMaps = new Array(N);
  const docFreq = new Map();

  // 1. Conteo TF por documento (ponderando título ×4 y mensajes de usuario ×1.5)
  for (let i = 0; i < N; i++) {
    const conv = conversations[i];
    const tf = new Map();

    const addTokens = (tokens, weight) => {
      for (let k = 0; k < tokens.length; k++) {
        const tok = tokens[k];
        tf.set(tok, (tf.get(tok) ?? 0) + weight);
      }
    };

    addTokens(tokenizeText(conv.title), 4.0);
    addTokens(tokenizeText(conv.userTextSample), 1.5);
    addTokens(tokenizeText(conv.assistantTextSample), 0.7);

    docTfMaps[i] = tf;
    for (const term of tf.keys()) {
      docFreq.set(term, (docFreq.get(term) ?? 0) + 1);
    }
  }

  // 2. Vectores TF-IDF normalizados (top-24 términos por conversación) + asignación de Clase
  const maxTagDf = Math.max(12, Math.floor(N * 0.095)); // evita mega-tags hairball
  const docVectors = new Array(N);
  const invertedIndex = new Map(); // term -> Array<{ docIdx, weight }>
  const termGlobalScore = new Map(); // para elegir Concept Hubs y Conceptos Futuros

  for (let i = 0; i < N; i++) {
    const conv = conversations[i];
    const tf = docTfMaps[i];

    // Puntaje de clase basado en léxico + bloques de código
    const classScores = new Map();
    if (conv.codeBlockCount >= 2) {
      classScores.set('ingenieria-software', Math.min(8, conv.codeBlockCount * 1.4));
    }

    const scoredTerms = [];
    for (const [term, rawTf] of tf.entries()) {
      const df = docFreq.get(term) ?? 1;
      const idf = Math.log((N + 1) / (df + 1)) + 1;
      const score = Math.log1p(rawTf) * idf;
      scoredTerms.push({ term, score, df });

      const matchedClasses = CLASS_KEYWORD_MAP.get(term);
      if (matchedClasses) {
        for (const cid of matchedClasses) {
          classScores.set(cid, (classScores.get(cid) ?? 0) + Math.log1p(rawTf) * 1.35);
        }
      }
    }

    scoredTerms.sort((a, b) => b.score - a.score);

    // Determinar clase primaria y secundaria
    const rankedClasses = Array.from(classScores.entries()).sort((a, b) => b[1] - a[1]);
    let primaryClass = 'referencia-general';
    let secondaryClass = null;
    if (rankedClasses.length > 0 && rankedClasses[0][1] >= 2.2) {
      primaryClass = rankedClasses[0][0];
      if (rankedClasses.length > 1 && rankedClasses[1][1] >= rankedClasses[0][1] * 0.58 && rankedClasses[1][1] >= 2.2) {
        secondaryClass = rankedClasses[1][0];
      }
    }
    conv.clase = primaryClass;
    conv.secondaryClase = secondaryClass;

    // Top 24 términos para similitud coseno (excluyendo términos presentes en >22% del corpus)
    const maxSimDf = Math.max(20, Math.floor(N * 0.22));
    const vecTerms = scoredTerms.filter((t) => t.df >= 2 && t.df <= maxSimDf).slice(0, 24);
    let normSq = 0;
    for (const t of vecTerms) normSq += t.score * t.score;
    const norm = Math.sqrt(normSq) || 1;

    const normVec = vecTerms.map((t) => ({ term: t.term, w: t.score / norm, df: t.df }));
    docVectors[i] = normVec;

    for (const t of normVec) {
      let postings = invertedIndex.get(t.term);
      if (!postings) {
        postings = [];
        invertedIndex.set(t.term, postings);
      }
      postings.push({ docIdx: i, w: t.w });
      termGlobalScore.set(t.term, (termGlobalScore.get(t.term) ?? 0) + t.w);
    }

    // Keywords y tags discriminativos (df entre 3 y maxTagDf)
    conv.keywords = scoredTerms.slice(0, 8).map((t) => ({
      term: t.term,
      score: Number(t.score.toFixed(3)),
    }));

    const topicTags = [];
    for (const t of scoredTerms) {
      if (t.df < 3 || t.df > maxTagDf) continue;
      const slug = slugifyTag(t.term);
      if (slug.length < 3) continue;
      if (!topicTags.includes(slug)) topicTags.push(slug);
      if (topicTags.length >= 4) break;
    }

    const year = conv.createTime > 0 ? new Date(conv.createTime * 1000).getUTCFullYear() : 2025;
    const depth =
      conv.wordCount >= 1800 || conv.messageCount >= 18
        ? 'profunda'
        : conv.wordCount >= 450 || conv.messageCount >= 6
          ? 'desarrollo'
          : 'semilla';

    const tags = [`clase/${primaryClass}`];
    if (secondaryClass) tags.push(`clase/${secondaryClass}`);
    for (const tt of topicTags) tags.push(`tema/${tt}`);
    tags.push(`anio/${year}`);
    tags.push(`profundidad/${depth}`);
    conv.tags = tags;
    conv.topicTerms = topicTags;
  }

  // 3. Selección de Concept Hubs (términos cohesivos frecuentes, top 48) y Conceptos Futuros [[?]] (nichos emergentes)
  const hubCandidates = [];
  const futureCandidates = [];
  for (const [term, df] of docFreq.entries()) {
    if (term.length < 4) continue;
    const slug = slugifyTag(term);
    if (slug.length < 4) continue;
    const gScore = termGlobalScore.get(term) ?? 0;
    if (df >= 10 && df <= maxTagDf) {
      hubCandidates.push({ term, slug, df, score: gScore });
    } else if (df >= 3 && df <= 6) {
      futureCandidates.push({ term, slug, df, score: gScore });
    }
  }
  hubCandidates.sort((a, b) => b.score - a.score);
  futureCandidates.sort((a, b) => b.score - a.score);

  const conceptHubs = hubCandidates.slice(0, 48);
  const conceptHubSet = new Set(conceptHubs.map((h) => h.term));

  const futureConceptsPool = futureCandidates.slice(0, 42);
  const futureConceptSet = new Set(futureConceptsPool.map((f) => f.term));

  // Asociar Conceptos Futuros [[?]] a conversaciones que los mencionen fuertemente
  for (let i = 0; i < N; i++) {
    const conv = conversations[i];
    const futs = [];
    for (const kw of conv.keywords) {
      if (futureConceptSet.has(kw.term)) {
        futs.push(capitalizeTerm(kw.term));
        if (futs.length >= 2) break;
      }
    }
    conv.futureConcepts = futs;
    conv.matchedHubs = [];
    for (const kw of conv.keywords) {
      if (conceptHubSet.has(kw.term)) {
        conv.matchedHubs.push(kw.term);
        if (conv.matchedHubs.length >= 2) break;
      }
    }
  }

  // 4. Relaciones tipadas por similitud coseno vía índice invertido (O(N * avgPostings), <1s para 2,136 chats)
  const MIN_SIM = 0.16;
  const MAX_RELATIONS = 6;
  const FOURTEEN_DAYS = 14 * 86400;

  for (let i = 0; i < N; i++) {
    const convA = conversations[i];
    const vecA = docVectors[i];
    const acc = new Map();
    const sharedMap = new Map();

    for (let k = 0; k < vecA.length; k++) {
      const { term, w } = vecA[k];
      const postings = invertedIndex.get(term);
      if (!postings || postings.length > maxTagDf * 2.2) continue;
      for (let p = 0; p < postings.length; p++) {
        const entry = postings[p];
        const j = entry.docIdx;
        if (j === i) continue;
        acc.set(j, (acc.get(j) ?? 0) + w * entry.w);
        let shared = sharedMap.get(j);
        if (!shared) {
          shared = [];
          sharedMap.set(j, shared);
        }
        if (shared.length < 3) shared.push(term);
      }
    }

    const candidates = [];
    for (const [j, sim] of acc.entries()) {
      if (sim < MIN_SIM) continue;
      const convB = conversations[j];
      const sameClass = convA.clase === convB.clase;
      const dt = Math.abs((convA.createTime || 0) - (convB.createTime || 0));
      let relType = 'relacionado';

      if (sameClass && dt <= FOURTEEN_DAYS && sim >= 0.22) {
        relType = 'continua';
      } else if (sim >= 0.34) {
        relType = 'mismo-proyecto';
      } else if (
        convA.createTime > 0 &&
        convB.createTime > 0 &&
        convB.createTime < convA.createTime &&
        convB.wordCount > convA.wordCount * 1.8 &&
        sim >= 0.21
      ) {
        relType = 'fuente-de';
      }

      const boosted = Math.min(0.99, sim * (sameClass ? 1.12 : 1.0));
      candidates.push({
        targetIdx: j,
        targetId: convB.id,
        targetTitle: convB.noteTitle,
        type: relType,
        weight: Number(boosted.toFixed(3)),
        sharedTerms: sharedMap.get(j) ?? [],
      });
    }

    candidates.sort((a, b) => b.weight - a.weight);
    convA.relations = candidates.slice(0, MAX_RELATIONS);
  }

  return { conceptHubs, futureConceptsPool };
}
