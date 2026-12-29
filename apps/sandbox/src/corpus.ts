import {
  AuxNodeFlag,
  DEFAULT_THEME_CONFIG,
  EdgeKindFlag,
  EdgeRelationType,
  NodeFlag,
  allocateSimulationBuffers,
  buildCsrAndMasses,
  createDeterministicRng,
  hexToRgbNormalized,
  sparsifyCompositeEdges,
  type EdgeRelationTypeValue,
  type FieldCluster,
  type GraphDataset,
  type GraphEdge,
  type GraphNode,
  type NoteClassType,
  type RawPairSignal,
  type TagNodeMode,
} from '@core-graph';

export type { TagNodeMode };

function normalizeNoteClass(rawClass?: string, isFuture?: boolean, domain?: string): NoteClassType {
  if (isFuture) return 'future_concept';
  if (domain === 'Tag') return 'tag';
  switch (String(rawClass ?? '').toLowerCase()) {
    case 'moc':
      return 'moc';
    case 'concept':
      return 'concept';
    case 'entity':
      return 'entity';
    case 'project':
      return 'project';
    case 'synthesis':
      return 'synthesis';
    case 'personal_note':
      return 'personal_note';
    case 'source_chat':
      return 'source_chat';
    case 'tag':
      return 'tag';
    case 'future_concept':
      return 'future_concept';
    default:
      return 'other';
  }
}

function mapPredicateToRelationType(predicate?: string): EdgeRelationTypeValue {
  switch (String(predicate ?? '').toLowerCase()) {
    case 'parent':
      return EdgeRelationType.PARENT;
    case 'concepts':
      return EdgeRelationType.CONCEPTS;
    case 'entities':
      return EdgeRelationType.ENTITIES;
    case 'sources':
      return EdgeRelationType.SOURCES;
    case 'continues':
      return EdgeRelationType.CONTINUES;
    case 'related':
      return EdgeRelationType.RELATED;
    case 'contradicts':
      return EdgeRelationType.CONTRADICTS;
    case 'tag':
      return EdgeRelationType.TAG;
    case 'project':
      return EdgeRelationType.PROJECT;
    default:
      return EdgeRelationType.GENERAL;
  }
}

interface SubAreaSpec {
  tag: string;
  label: string;
  concepts: readonly [string, string, string];
  entity: string;
}

interface SemanticDomainSpec {
  id: string;
  label: string;
  affinities: readonly [number, number, number];
  formats: readonly string[];
  subAreas: readonly [SubAreaSpec, SubAreaSpec, SubAreaSpec, SubAreaSpec];
}

const SEMANTIC_DOMAINS: readonly SemanticDomainSpec[] = [
  {
    id: 'ingenieria_software',
    label: 'Ingeniería',
    affinities: [1, 2, 7],
    formats: ['fmt/arquitectura', 'fmt/codigo', 'fmt/decision', 'fmt/guia'],
    subAreas: [
      { tag: 'arquitectura_web', label: 'Arquitectura Web', concepts: ['Monorepo Modular', 'Aislamiento de Capas', 'Estado Inmutable'], entity: 'TypeScript' },
      { tag: 'shaders_gpu', label: 'Motores GPU', concepts: ['Instancing WebGL2', 'Tone Mapping HDR', 'Pipeline WebGPU'], entity: 'WebGL2' },
      { tag: 'datos_busqueda', label: 'Datos y Búsqueda', concepts: ['Índice FTS5', 'Buffer SoA Zero-GC', 'Manifiesto Idempotente'], entity: 'SQLite FTS5' },
      { tag: 'automatizacion_cli', label: 'Automatización', concepts: ['Compilador Determinista', 'Linter Ontológico', 'Escáner Privacidad'], entity: 'esbuild' },
    ],
  },
  {
    id: 'ia_modelos',
    label: 'IA & Modelos',
    affinities: [0, 2, 3],
    formats: ['fmt/investigacion', 'fmt/arquitectura', 'fmt/comparativa', 'fmt/codigo'],
    subAreas: [
      { tag: 'agentes_mcp', label: 'Agentes y MCP', concepts: ['Orquestación de Agentes', 'Memoria Episódica IA', 'Herramientas MCP'], entity: 'Antigravity' },
      { tag: 'rag_embeddings', label: 'RAG y Embeddings', concepts: ['Búsqueda Híbrida', 'Chunking Semántico', 'Similitud Coseno'], entity: 'PyTorch' },
      { tag: 'razonamiento_llm', label: 'Razonamiento LLM', concepts: ['Cadena de Pensamiento', 'Verificación Formal', 'Destilación de Modelos'], entity: 'Claude' },
      { tag: 'evaluacion_ia', label: 'Evaluación IA', concepts: ['Calibración de Confianza', 'Detección de Alucinación', 'Benchmarks Reales'], entity: 'Gemini' },
    ],
  },
  {
    id: 'grafos_3d',
    label: 'Conectómica 3D',
    affinities: [0, 3, 6],
    formats: ['fmt/arquitectura', 'fmt/investigacion', 'fmt/analisis', 'fmt/codigo'],
    subAreas: [
      { tag: 'topologia_leiden', label: 'Topología Leiden', concepts: ['Modularidad Jerárquica', 'Vector de Fiedler', 'Puentes Inter-Zona'], entity: 'Leiden Alg' },
      { tag: 'barnes_hut_3d', label: 'Física Barnes-Hut', concepts: ['Octree Plano 3D', 'Energía LinLog', 'Integrador Swing-Traction'], entity: 'Web Worker' },
      { tag: 'bundling_heb', label: 'Tractografía HEB', concepts: ['Bundling Jerárquico', 'Cintas Bézier AA', 'Espacio Negativo'], entity: 'Metal WKWebView' },
      { tag: 'navegacion_3d', label: 'Navegación Espacial', concepts: ['Dolly-Through 3D', 'Pathfinder CSR', 'Zoom Semántico'], entity: 'Vite' },
    ],
  },
  {
    id: 'neurociencia',
    label: 'Neurociencia',
    affinities: [2, 4, 5],
    formats: ['fmt/investigacion', 'fmt/analisis', 'fmt/sintesis', 'fmt/referencia'],
    subAreas: [
      { tag: 'memoria_consolidacion', label: 'Memoria y Trazo', concepts: ['Consolidación Sináptica', 'Memoria Asociativa', 'Engrama Cortical'], entity: 'Hipocampo' },
      { tag: 'plasticidad_redes', label: 'Plasticidad Neuronal', concepts: ['Plasticidad Hebbiana', 'Poda Sináptica', 'Red por Defecto DMN'], entity: 'Ramón y Cajal' },
      { tag: 'atencion_flujo', label: 'Atención y Flujo', concepts: ['Atención Selectiva', 'Carga Cognitiva', 'Estado de Flujo'], entity: 'Dopamina' },
      { tag: 'sueno_ritmos', label: 'Sueño y Ritmos', concepts: ['Oscilaciones Gamma', 'Ritmo Circadiano', 'Sueño REM'], entity: 'Matthew Walker' },
    ],
  },
  {
    id: 'ciencia_salud',
    label: 'Ciencia & Salud',
    affinities: [3, 11, 13],
    formats: ['fmt/guia', 'fmt/analisis', 'fmt/investigacion', 'fmt/referencia'],
    subAreas: [
      { tag: 'nutricion_metabolismo', label: 'Nutrición', concepts: ['Sensibilidad Insulínica', 'Ayuno Intermitente', 'Micronutrientes Base'], entity: 'Metabolismo' },
      { tag: 'fisiologia_entreno', label: 'Entrenamiento', concepts: ['Hipertrofia Progresiva', 'Capacidad Aeróbica VO2', 'Recuperación Muscular'], entity: 'Fisiología' },
      { tag: 'fisica_complejidad', label: 'Complejidad Física', concepts: ['Entropía Informacional', 'Sistemas Emergentes', 'Leyes de Potencia'], entity: 'Feynman' },
      { tag: 'bioestadistica', label: 'Biomedicina', concepts: ['Biomarcadores Sanguíneos', 'Evidencia Clínica', 'Regulación Cortisol'], entity: 'PubMed' },
    ],
  },
  {
    id: 'filosofia',
    label: 'Filosofía',
    affinities: [3, 10, 11],
    formats: ['fmt/reflexion', 'fmt/sintesis', 'fmt/analisis', 'fmt/aforismo'],
    subAreas: [
      { tag: 'epistemologia', label: 'Epistemología', concepts: ['Falsabilidad Científica', 'Mapas vs Territorio', 'Conocimiento Tácito'], entity: 'Karl Popper' },
      { tag: 'estoicismo_etica', label: 'Estoicismo y Ética', concepts: ['Dicotomía del Control', 'Amor Fati', 'Virtud Práctica'], entity: 'Marco Aurelio' },
      { tag: 'logica_sesgos', label: 'Lógica y Sesgos', concepts: ['Sesgos y Falacias', 'Pensamiento de Primer Principio', 'Inversión Mental'], entity: 'Kahneman' },
      { tag: 'existencialismo', label: 'Existencialismo', concepts: ['Tiempo y Finitud', 'Sentido y Libertad', 'Conciencia Fenomenológica'], entity: 'Hofstadter' },
    ],
  },
  {
    id: 'diseno_estetica',
    label: 'Diseño & Óptica',
    affinities: [2, 0, 10],
    formats: ['fmt/arquitectura', 'fmt/guia', 'fmt/analisis', 'fmt/borrador'],
    subAreas: [
      { tag: 'colorimetria_oklch', label: 'Colorimetría', concepts: ['Espacio Perceptual OKLCH', 'Contraste de Luminancia', 'Paletas No-Pastel'], entity: 'MatCap Atlas' },
      { tag: 'sistemas_ui', label: 'Sistemas UI/UX', concepts: ['Jerarquía Visual', 'Microinteracciones', 'Diseño iOS-First'], entity: 'Figma' },
      { tag: 'tipografia_ritmo', label: 'Tipografía y Ritmo', concepts: ['Retícula Modular', 'Legibilidad en Oscuro', 'Proporción Fluida'], entity: 'Blender' },
      { tag: 'arte_generativo', label: 'Estética Generativa', concepts: ['Geometría Orgánica', 'Lente Gravitacional', 'Composición Minimalista'], entity: 'ShaderToy' },
    ],
  },
  {
    id: 'pkm_sistemas',
    label: 'PKM & Sistemas',
    affinities: [0, 8, 12],
    formats: ['fmt/mapa', 'fmt/guia', 'fmt/arquitectura', 'fmt/decision'],
    subAreas: [
      { tag: 'zettelkasten', label: 'Zettelkasten', concepts: ['Nota Atómica', 'MOC Estructural', 'Enlace Bidireccional'], entity: 'Obsidian' },
      { tag: 'ontologia_vault', label: 'Ontología Personal', concepts: ['Vocabulario Cerrado', 'Relaciones Tipadas', 'Triaje de Fuentes'], entity: 'Obsidian Bases' },
      { tag: 'habitos_foco', label: 'Hábitos y Foco', concepts: ['Trabajo Profundo', 'Bucle de Retroalimentación', 'Higiene Atencional'], entity: 'Cal Newport' },
      { tag: 'flujos_personales', label: 'Flujos y Revisión', concepts: ['Revisión Semanal', 'Destilación Progresiva', 'Sincronización Git iOS'], entity: 'Git CLI' },
    ],
  },
  {
    id: 'estrategia_producto',
    label: 'Estrategia',
    affinities: [7, 9, 1],
    formats: ['fmt/decision', 'fmt/comparativa', 'fmt/analisis', 'fmt/sintesis'],
    subAreas: [
      { tag: 'producto_diseno', label: 'Producto', concepts: ['Propuesta de Valor', 'Iteración Basada en Uso', 'Fricción Cero'], entity: 'Linear' },
      { tag: 'modelos_decision', label: 'Toma de Decisiones', concepts: ['Asimetría de Riesgo', 'Opcionalidad Real', 'Costo de Oportunidad'], entity: 'Taleb' },
      { tag: 'metricas_roi', label: 'Métricas y ROI', concepts: ['Apalancamiento Cognitivo', 'Retorno Compuesto', 'Cuellos de Botella'], entity: 'Notion' },
      { tag: 'posicionamiento', label: 'Posicionamiento', concepts: ['Ventaja Diferencial', 'Narrativa de Mercado', 'Ecosistema Abierto'], entity: 'GitHub' },
    ],
  },
  {
    id: 'finanzas_economia',
    label: 'Finanzas',
    affinities: [8, 5, 13],
    formats: ['fmt/analisis', 'fmt/comparativa', 'fmt/decision', 'fmt/referencia'],
    subAreas: [
      { tag: 'inversion_riesgo', label: 'Inversión', concepts: ['Interés Compuesto', 'Asignación de Activos', 'Margen de Seguridad'], entity: 'ETF Indexado' },
      { tag: 'macroeconomia', label: 'Macroeconomía', concepts: ['Ciclos de Liquidez', 'Inflación Real', 'Productividad Marginal'], entity: 'Banca Central' },
      { tag: 'fiscalidad_control', label: 'Control Financiero', concepts: ['Flujo de Caja Libre', 'Presupuesto Base Cero', 'Planificación Fiscal'], entity: 'Contabilidad' },
      { tag: 'cripto_defi', label: 'Activos Digitales', concepts: ['Criptoactivos y DeFi', 'Custodia Propia', 'Escasez Programable'], entity: 'Protocolo L1' },
    ],
  },
  {
    id: 'escritura_narrativa',
    label: 'Escritura',
    affinities: [5, 11, 12],
    formats: ['fmt/poesia', 'fmt/reflexion', 'fmt/aforismo', 'fmt/borrador'],
    subAreas: [
      { tag: 'poesia_aforismos', label: 'Poesía y Aforismo', concepts: ['Síntesis Poética', 'Imagen y Metáfora', 'Silencio en el Verso'], entity: 'Borges' },
      { tag: 'ensayo_critico', label: 'Ensayo Crítico', concepts: ['Tesis y Contratesis', 'Claridad Argumental', 'Voz Propia'], entity: 'Montaigne' },
      { tag: 'storytelling', label: 'Narrativa y Guión', concepts: ['Arco de Transformación', 'Tensión Dramática', 'Subtexto Narrativo'], entity: 'Rilke' },
      { tag: 'diario_memoria', label: 'Diario y Crónica', concepts: ['Escritura Introspectiva', 'Memoria Autobiográfica', 'Fragmento Vivo'], entity: 'Cuaderno de Notas' },
    ],
  },
  {
    id: 'psicologia_vinculos',
    label: 'Psicología',
    affinities: [5, 10, 3],
    formats: ['fmt/reflexion', 'fmt/diario', 'fmt/analisis', 'fmt/sintesis'],
    subAreas: [
      { tag: 'emociones_regulacion', label: 'Regulación Emocional', concepts: ['Resiliencia Afectiva', 'Sombra y Proyección', 'Calma Somática'], entity: 'Carl Jung' },
      { tag: 'vinculos_apego', label: 'Vínculos y Apego', concepts: ['Escucha Profunda', 'Límites Saludables', 'Empatía Cognitiva'], entity: 'Viktor Frankl' },
      { tag: 'identidad_proposito', label: 'Identidad', concepts: ['Coherencia Interna', 'Vocación y Oficio', 'Metacognición Personal'], entity: 'Diario Nocturno' },
      { tag: 'creatividad_inconsciente', label: 'Inconsciente', concepts: ['Sueños y Vigilia', 'Incubación Creativa', 'Asociación Libre'], entity: 'Psicología Analítica' },
    ],
  },
  {
    id: 'educacion_lecturas',
    label: 'Lecturas',
    affinities: [7, 10, 5],
    formats: ['fmt/sintesis', 'fmt/referencia', 'fmt/investigacion', 'fmt/guia'],
    subAreas: [
      { tag: 'aprendizaje_activo', label: 'Aprendizaje', concepts: ['Repetición Espaciada', 'Práctica Deliberada', 'Transferencia Conceptual'], entity: 'Anki' },
      { tag: 'sintesis_libros', label: 'Libros y Fuentes', concepts: ['Lectura Analítica', 'Fichas Bibliográficas', 'Diálogo entre Autores'], entity: 'Biblioteca Personal' },
      { tag: 'idiomas_semantica', label: 'Idiomas y Semántica', concepts: ['Etimología Comparada', 'Pragmática Lingüística', 'Bilingüismo Técnico'], entity: 'Lingüística' },
      { tag: 'historia_ideas', label: 'Historia de Ideas', concepts: ['Genealogía Conceptual', 'Revoluciones Científicas', 'Paradigmas Técnicos'], entity: 'Thomas Kuhn' },
    ],
  },
  {
    id: 'cultura_vida',
    label: 'Cultura & Vida',
    affinities: [6, 10, 4],
    formats: ['fmt/consulta', 'fmt/lista', 'fmt/guia', 'fmt/diario'],
    subAreas: [
      { tag: 'musica_cine', label: 'Música y Cine', concepts: ['Armonía y Timbre', 'Lenguaje Cinematográfico', 'Estética Sonora'], entity: 'DaVinci Resolve' },
      { tag: 'viajes_geografia', label: 'Viajes y Lugares', concepts: ['Cartografía Urbana', 'Itinerarios Culturales', 'Arquitectura Local'], entity: 'Atlas Cultural' },
      { tag: 'gastronomia_hogar', label: 'Cocina y Hogar', concepts: ['Técnica Culinaria', 'Diseño de Espacios', 'Rituales Cotidianos'], entity: 'Recetario Base' },
      { tag: 'hardware_movilidad', label: 'Hardware y Movilidad', concepts: ['Ergonomía Digital', 'Automóviles y Vehículos', 'Ecosistema Móvil'], entity: 'iPhone 15 Pro' },
    ],
  },
];

interface SemanticProjectSpec {
  label: string;
  members: ReadonlyArray<readonly [number, number]>; // [domainIdx, subAreaIdx]
}

const SEMANTIC_PROJECTS: readonly SemanticProjectSpec[] = [
  { label: 'Proyecto · Connectome 3D', members: [[2, 0], [2, 1], [0, 1], [6, 0]] },
  { label: 'Proyecto · Pipeline Ontológico', members: [[0, 2], [0, 3], [7, 1], [1, 1]] },
  { label: 'Proyecto · Bóveda iOS Sync', members: [[7, 0], [7, 3], [0, 0], [13, 3]] },
  { label: 'Proyecto · Laboratorio Shaders HDR', members: [[0, 1], [2, 2], [6, 0], [6, 3]] },
  { label: 'Proyecto · Agentes Locales MCP', members: [[1, 0], [1, 2], [0, 3]] },
  { label: 'Proyecto · Buscador Semántico FTS5', members: [[0, 2], [1, 1], [7, 1]] },
  { label: 'Proyecto · Mapa de Neuroplasticidad', members: [[3, 0], [3, 1], [2, 0]] },
  { label: 'Proyecto · Protocolo Sueño y Foco', members: [[3, 2], [3, 3], [7, 2], [4, 1]] },
  { label: 'Proyecto · Cuaderno de Aforismos', members: [[10, 0], [10, 3], [5, 3], [11, 2]] },
  { label: 'Proyecto · Ensayo Mente Extendida', members: [[5, 0], [3, 0], [10, 1], [12, 3]] },
  { label: 'Proyecto · Arquitectura de Decisiones', members: [[8, 1], [5, 2], [9, 0]] },
  { label: 'Proyecto · Cartera Largo Plazo', members: [[9, 0], [9, 1], [9, 2], [8, 2]] },
  { label: 'Proyecto · Sistema de Lectura Activa', members: [[12, 0], [12, 1], [7, 0]] },
  { label: 'Proyecto · Atlas de Sesgos Cognitivos', members: [[5, 2], [3, 2], [11, 0]] },
  { label: 'Proyecto · Diseño Táctil Oscuro', members: [[6, 1], [6, 2], [2, 3]] },
  { label: 'Proyecto · Diario Reflexivo', members: [[10, 3], [11, 1], [11, 2], [11, 3]] },
  { label: 'Proyecto · Bio-Optimización Anual', members: [[4, 0], [4, 1], [4, 3]] },
  { label: 'Proyecto · Estudio de Complejidad', members: [[4, 2], [2, 1], [5, 0]] },
  { label: 'Proyecto · Narrativa Visual 3D', members: [[6, 3], [10, 2], [13, 0]] },
  { label: 'Proyecto · Evaluación de LLMs', members: [[1, 2], [1, 3], [8, 0]] },
  { label: 'Proyecto · Guía de Producto Minimal', members: [[8, 0], [8, 3], [6, 1]] },
  { label: 'Proyecto · Archivo Cultural y Viajes', members: [[13, 0], [13, 1], [13, 2]] },
  { label: 'Proyecto · Genealogía del Conocimiento', members: [[12, 2], [12, 3], [5, 1]] },
  { label: 'Proyecto · DeFi y Soberanía Digital', members: [[9, 3], [0, 3], [8, 1]] },
];

const CHAT_TITLES_BY_FMT: Record<string, readonly string[]> = {
  'fmt/arquitectura': ['Diseño de', 'Arquitectura para', 'Estructura de', 'Separación en'],
  'fmt/codigo': ['Implementación de', 'Optimización de', 'Depuración en', 'Refactor de'],
  'fmt/investigacion': ['Estudio sobre', 'Papel de', 'Evidencia en', 'Exploración de'],
  'fmt/analisis': ['Análisis de', 'Diagnóstico sobre', 'Desglose de', 'Evaluación de'],
  'fmt/comparativa': ['Comparativa de', 'Trade-offs en', 'Contraste entre', 'Alternativas para'],
  'fmt/decision': ['Decisión sobre', 'Criterio para', 'Marco de', 'Estrategia en'],
  'fmt/guia': ['Guía práctica de', 'Protocolo de', 'Checklist para', 'Flujo de'],
  'fmt/sintesis': ['Síntesis de', 'Compendio sobre', 'Resumen integrado:', 'Mapa clave de'],
  'fmt/referencia': ['Referencia de', 'Notas clave sobre', 'Glosario de', 'Base sobre'],
  'fmt/consulta': ['Consulta sobre', 'Ajuste de', 'Detalles de', 'Revisión de'],
  'fmt/lista': ['Catálogo de', 'Selección de', 'Colección sobre', 'Recursos de'],
  'fmt/borrador': ['Borrador sobre', 'Esbozo de', 'Apunte de', 'Nota en curso:'],
  'fmt/mapa': ['Índice de', 'Mapa de', 'Eje de', 'Panorámica de'],
  'fmt/reflexion': ['Reflexión sobre', 'Meditación acerca de', 'Pensar sobre', 'Observación de'],
  'fmt/poesia': ['Versos sobre', 'Fragmento:', 'Cadencia de', 'Poema:'],
  'fmt/diario': ['Entrada sobre', 'Bitácora de', 'Registro:', 'Nota personal:'],
  'fmt/aforismo': ['Aforismo:', 'Máxima sobre', 'Sentencia de', 'Idea breve:'],
};

/**
 * Promueve centros ontológicos reales (`moc`, `project`, `concept`, `entity`, `synthesis`,
 * `#sub/*` específicos) y hubs topológicos a `NodeFlag.HUB` según su clase real y grado,
 * generando varianza orgánica multi-escala de núcleos sin inventarlos visualmente.
 */
function promoteOntologicalNuclei(
  nodes: GraphNode[],
  buffers: GraphDataset['buffers'],
  degrees: Uint32Array,
): void {
  const N = nodes.length;
  let realCount = 0;
  for (let i = 0; i < N; i++) {
    if (((buffers.nodeFlags[i] ?? 0) & NodeFlag.FUTURE) === 0) realCount++;
  }
  const umbrellaLimit = Math.max(24, Math.floor(realCount * 0.14));

  for (let i = 0; i < N; i++) {
    const node = nodes[i];
    if (!node || ((buffers.nodeFlags[i] ?? 0) & NodeFlag.FUTURE) !== 0) continue;
    const deg = degrees[i] ?? 0;
    const cls = node.noteClass;

    let promote = false;
    if (cls === 'moc' && deg >= 4) {
      promote = true;
    } else if (cls === 'project' && deg >= 5) {
      promote = true;
    } else if (cls === 'concept' && deg >= 8) {
      promote = true;
    } else if (cls === 'entity' && deg >= 8) {
      promote = true;
    } else if (cls === 'synthesis' && deg >= 7) {
      promote = true;
    } else if (cls === 'tag') {
      const lbl = node.label.toLowerCase();
      const isSpecificSub = lbl.startsWith('#sub/') || (!lbl.startsWith('#fmt/') && !lbl.startsWith('#rev/') && !lbl.startsWith('#dom/'));
      if (isSpecificSub && deg >= 14 && deg <= umbrellaLimit) {
        promote = true;
      } else if (lbl.startsWith('#dom/') && deg >= 20 && deg <= Math.floor(realCount * 0.22)) {
        promote = true;
      } else {
        // Evitar que un tag paraguas masivo (#fmt/nota) se convierta en el único super-hub
        buffers.nodeFlags[i] = buffers.nodeFlags[i]! & ~NodeFlag.HUB;
        node.isHub = false;
        continue;
      }
    }

    if (promote) {
      buffers.nodeFlags[i] = buffers.nodeFlags[i]! | NodeFlag.HUB;
      node.isHub = true;
    }
  }

  // Respaldo topológico (Top 2.5% real por grado) para datasets JSON sin clases explícitas
  const realIndices: number[] = [];
  for (let i = 0; i < N; i++) {
    if (((buffers.nodeFlags[i] ?? 0) & NodeFlag.FUTURE) === 0 && nodes[i]?.noteClass !== 'tag') {
      realIndices.push(i);
    }
  }
  realIndices.sort((a, b) => (degrees[b] ?? 0) - (degrees[a] ?? 0));
  const quota = Math.max(4, Math.floor(realIndices.length * 0.025));
  for (let k = 0; k < quota && k < realIndices.length; k++) {
    const idx = realIndices[k]!;
    if ((degrees[idx] ?? 0) >= 5) {
      buffers.nodeFlags[idx] = buffers.nodeFlags[idx]! | NodeFlag.HUB;
      nodes[idx]!.isHub = true;
    }
  }
}

export interface TagNodeExperimentOptions {
  mode: TagNodeMode;
  edgeWeight: number;
  hideSources?: boolean;
}

export interface TagMaterializationStats {
  mode: TagNodeMode;
  tagNodesAdded: number;
  tagEdgesAdded: number;
  maxTagDegree: number;
  skippedUmbrellaTags: number;
}

export interface DatasetWithTagStats {
  dataset: GraphDataset;
  tagStats: TagMaterializationStats;
}

/**
 * Materializa `#tags` como esferas reales en la red (al estilo del visor clásico de Obsidian)
 * para evaluar si colapsan o deforman la topología Leiden + LinLog + Barnes-Hut 3D.
 */
function materializeTagNodes(
  base: GraphDataset,
  opts: TagNodeExperimentOptions,
): DatasetWithTagStats {
  if (opts.mode === 'off') {
    return {
      dataset: base,
      tagStats: {
        mode: 'off',
        tagNodesAdded: 0,
        tagEdgesAdded: 0,
        maxTagDegree: 0,
        skippedUmbrellaTags: 0,
      },
    };
  }

  const baseN = base.buffers.nodeCount;
  const realCount = base.nodes.filter((n) => !n.isFuture).length;
  const tagMembers = new Map<string, number[]>();

  for (let i = 0; i < baseN; i++) {
    const node = base.nodes[i];
    if (!node || node.isFuture || !Array.isArray(node.tags)) continue;
    const seen = new Set<string>();
    for (let t = 0; t < node.tags.length; t++) {
      const raw = String(node.tags[t] ?? '').trim();
      if (!raw) continue;
      const clean = raw.startsWith('#') ? raw.slice(1) : raw;
      const norm = clean.toLowerCase();
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      let list = tagMembers.get(norm);
      if (!list) {
        list = [];
        tagMembers.set(norm, list);
      }
      list.push(i);
    }
  }

  const maxSelectiveMembers = Math.max(12, Math.floor(realCount * 0.12));
  const selectedTags: Array<{ tag: string; members: number[] }> = [];
  let skippedUmbrellaTags = 0;

  tagMembers.forEach((members, tag) => {
    if (opts.mode === 'selective') {
      const isUmbrellaPrefix = /^(dom|fmt|rev)\//.test(tag) || tag === 'atomica' || tag === 'moc';
      if (members.length < 2 || members.length > maxSelectiveMembers || isUmbrellaPrefix) {
        skippedUmbrellaTags++;
        return;
      }
    }
    selectedTags.push({ tag, members });
  });

  if (selectedTags.length === 0) {
    return {
      dataset: base,
      tagStats: {
        mode: opts.mode,
        tagNodesAdded: 0,
        tagEdgesAdded: 0,
        maxTagDegree: 0,
        skippedUmbrellaTags,
      },
    };
  }

  const rng = createDeterministicRng(902107 ^ baseN);
  const oldB = base.buffers;
  const tagCount = selectedTags.length;
  const totalN = baseN + tagCount;
  const newNodes: GraphNode[] = base.nodes.map((n) => ({ ...n }));
  const extraEdges: GraphEdge[] = [];

  const tagPos = new Float32Array(tagCount * 3);
  const tagFlags = new Uint8Array(tagCount);
  const tagAux = new Uint8Array(tagCount);
  const tagInfo = new Float32Array(tagCount);
  const tagRec = new Float32Array(tagCount);

  let maxTagDegree = 0;
  const baseWeight = Math.max(0.05, Math.min(1, opts.edgeWeight));
  const logDenom = Math.log(Math.max(3, realCount + 1));

  for (let k = 0; k < tagCount; k++) {
    const { tag, members } = selectedTags[k]!;
    const idx = baseN + k;
    if (members.length > maxTagDegree) maxTagDegree = members.length;

    // Peso adaptativo por especificidad (IDF):
    // - `sub/*` específicos: alta cohesión local -> forman meso-núcleos semánticos reales
    // - `dom/*`: anclaje macro moderado sin aplastar sub-áreas
    // - `fmt/*` y `rev/*`: facetas tipológicas suaves para no cortocircuitar comunidades semánticas en Leiden
    const idfRatio = Math.max(0.14, Math.min(1.0, Math.log((realCount + 1) / (members.length + 1)) / logDenom));
    const isSubTag = tag.startsWith('sub/');
    const isDomTag = tag.startsWith('dom/');
    const isUmbrella = /^(fmt|rev)\//.test(tag) || members.length > realCount * 0.14;
    const umbrellaScale = isSubTag ? 1.08 : isDomTag ? 0.36 : isUmbrella ? 0.10 : 0.78;
    const wEdge = Math.max(0.06, Math.min(0.92, baseWeight * idfRatio * umbrellaScale));

    // Posición inicial en baricentro de sus notas miembro + ligero jitter
    let bx = 0;
    let by = 0;
    let bz = 0;
    for (let m = 0; m < members.length; m++) {
      const mi = members[m]!;
      bx += oldB.nodePositions[mi * 3]!;
      by += oldB.nodePositions[mi * 3 + 1]!;
      bz += oldB.nodePositions[mi * 3 + 2]!;
      extraEdges.push({
        index: 0,
        sourceIndex: mi,
        targetIndex: idx,
        weight: wEdge,
        kindFlags: EdgeKindFlag.SHARED_TAG | EdgeKindFlag.EXPLICIT_LINK,
        relationType: EdgeRelationType.TAG,
      });
    }
    const inv = 1 / Math.max(1, members.length);
    tagPos[k * 3] = bx * inv + (rng() - 0.5) * 8;
    tagPos[k * 3 + 1] = by * inv + (rng() - 0.5) * 8;
    tagPos[k * 3 + 2] = bz * inv + (rng() - 0.5) * 8;

    const isHubTag = (isSubTag && members.length >= 14) || (!isUmbrella && !isDomTag && members.length >= 16);
    if (isHubTag) tagFlags[k] = NodeFlag.HUB;
    tagInfo[k] = isUmbrella
      ? 0.18
      : Math.min(0.88, (isSubTag ? 0.42 : 0.28) + Math.log1p(members.length) / 9);
    tagRec[k] = 0.72;

    newNodes.push({
      index: idx,
      id: `tag:${tag}`,
      label: `#${tag}`,
      clusterId: 0,
      noteClass: 'tag',
      domain: 'Tag',
      tags: [`#${tag}`],
      degree: members.length,
      isHub: isHubTag,
      recency: tagRec[k],
      infoDensity: tagInfo[k],
    });
  }

  const allEdges = [...base.edges, ...extraEdges].sort((a, b) => b.weight - a.weight);
  const totalE = allEdges.length;
  const buffers = allocateSimulationBuffers(totalN, totalE, Math.max(16, base.clusters.length));

  buffers.nodePositions.set(oldB.nodePositions, 0);
  buffers.nodePositions.set(tagPos, baseN * 3);
  buffers.nodeFlags.set(oldB.nodeFlags, 0);
  buffers.nodeFlags.set(tagFlags, baseN);
  buffers.nodeAuxFlags.set(oldB.nodeAuxFlags, 0);
  buffers.nodeAuxFlags.set(tagAux, baseN);
  buffers.nodeClusterIds.set(oldB.nodeClusterIds, 0);
  buffers.nodeInfoDensity.set(oldB.nodeInfoDensity, 0);
  buffers.nodeInfoDensity.set(tagInfo, baseN);
  buffers.nodeRecency.set(oldB.nodeRecency, 0);
  buffers.nodeRecency.set(tagRec, baseN);
  buffers.clusterColorsRgb.set(
    oldB.clusterColorsRgb.subarray(0, Math.min(oldB.clusterColorsRgb.length, buffers.clusterColorsRgb.length)),
  );

  for (let e = 0; e < totalE; e++) {
    const edge = allEdges[e]!;
    edge.index = e;
    buffers.edgeSources[e] = edge.sourceIndex;
    buffers.edgeTargets[e] = edge.targetIndex;
    buffers.edgeWeights[e] = edge.weight;
    buffers.edgeKindFlags[e] = edge.kindFlags;
    buffers.edgeRelationType[e] = edge.relationType ?? EdgeRelationType.GENERAL;
  }

  const csrData = buildCsrAndMasses(
    totalN,
    buffers.edgeSources,
    buffers.edgeTargets,
    buffers.edgeWeights,
    buffers.edgeKindFlags,
    buffers.nodeFlags,
    buffers.nodeInfoDensity,
  );
  buffers.nodeMasses.set(csrData.masses);
  buffers.nodeRadii.set(csrData.radii);

  let maxDeg = 1;
  for (let i = 0; i < totalN; i++) {
    const d = csrData.degrees[i]!;
    newNodes[i]!.degree = d;
    if (d > maxDeg) maxDeg = d;
  }
  for (let i = 0; i < totalN; i++) {
    buffers.nodeWeights[i] = csrData.degrees[i]! / maxDeg;
  }
  promoteOntologicalNuclei(newNodes, buffers, csrData.degrees);

  return {
    dataset: {
      schemaVersion: base.schemaVersion,
      datasetId: `${base.datasetId}:tags-${opts.mode}`,
      nodes: newNodes,
      edges: allEdges,
      clusters: base.clusters.map((c) => ({ ...c })),
      buffers,
      csr: csrData.full,
      generatedAt: Date.now(),
    },
    tagStats: {
      mode: opts.mode,
      tagNodesAdded: tagCount,
      tagEdgesAdded: extraEdges.length,
      maxTagDegree,
      skippedUmbrellaTags,
    },
  };
}

/**
 * Genera un corpus semántico-tipológico multi-nivel en nube caótica 3D inicial (sin hemisferios impuestos):
 * - 14 macro-dominios × 4 sub-áreas temáticas = 56 constelaciones mesoscópicas reales
 * - 14 Macro-MOCs + 56 Sub-MOCs + 168 Conceptos nombrados + 56 Entidades + 24 Proyectos + Síntesis puente
 * - Taxonomía cerrada de ~86 tags discriminativos (`dom/*`, `sub/*` 1:1, `fmt/*`, `rev/*`)
 * - Relaciones tipadas 3D coherentes (`PARENT`, `CONCEPTS`, `ENTITIES`, `PROJECT`, `SOURCES`, `CONTINUES`, `CONTRADICTS`, `RELATED`)
 * - Conceptos futuros `[[?]]` con física estrictamente asimétrica
 */
export function generateOrganicCorpus(
  totalNodes: number,
  seed = 202650,
  tagOpts: TagNodeExperimentOptions = { mode: 'classic', edgeWeight: 0.65 },
): DatasetWithTagStats {
  const rng = createDeterministicRng(seed);
  const futureCount = Math.max(24, Math.round(totalNodes * 0.05));
  const realCount = Math.max(80, totalNodes - futureCount);
  const domCount = SEMANTIC_DOMAINS.length;
  const subPerDom = 4;
  const totalSubs = domCount * subPerDom;

  const nodes: GraphNode[] = [];
  const nodeFlags = new Uint8Array(totalNodes);
  const nodeAuxFlags = new Uint8Array(totalNodes);
  const infoDensity = new Float32Array(totalNodes);
  const recency = new Float32Array(totalNodes);
  const initialPos = new Float32Array(totalNodes * 3);
  const domOf = new Uint8Array(totalNodes);
  const subOf = new Uint8Array(totalNodes);

  const randomSpherePos = (idx: number, radiusMax: number, minR = 0): void => {
    const u = rng() * 2 - 1;
    const th = rng() * Math.PI * 2;
    const rp = Math.sqrt(Math.max(0, 1 - u * u));
    const r = minR > 0 ? minR + rng() * (radiusMax - minR) : radiusMax * Math.cbrt(rng());
    initialPos[idx * 3] = Math.cos(th) * rp * r;
    initialPos[idx * 3 + 1] = u * r;
    initialPos[idx * 3 + 2] = Math.sin(th) * rp * r;
  };

  interface PairMeta {
    signal: RawPairSignal;
    relType: EdgeRelationTypeValue;
  }
  const pairMap = new Map<number, PairMeta>();
  const addLink = (
    a: number,
    b: number,
    relType: EdgeRelationTypeValue,
    opts: {
      explicit?: boolean;
      embed?: boolean;
      recip?: boolean;
      cocit?: number;
      tagCos?: number;
      sem?: number;
      isFuture?: boolean;
    } = {},
  ): void => {
    if (a === b || a < 0 || b < 0 || a >= totalNodes || b >= totalNodes) return;
    const u = a < b ? a : b;
    const v = a < b ? b : a;
    const key = u * totalNodes + v;
    const existing = pairMap.get(key);
    if (!existing) {
      pairMap.set(key, {
        relType,
        signal: {
          source: a,
          target: b,
          hasExplicitLink: opts.explicit ?? true,
          hasEmbed: opts.embed ?? false,
          mentionCount: opts.explicit === false ? 0 : 1,
          isReciprocal: opts.recip ?? false,
          cocitationScore: opts.cocit ?? 0,
          tagIdfCosine: opts.tagCos ?? 0,
          semanticCosine: opts.sem ?? 0,
          isFutureLink: opts.isFuture ?? false,
        },
      });
    } else {
      if (opts.explicit !== false) {
        existing.signal.hasExplicitLink = true;
        existing.signal.mentionCount++;
      }
      if (opts.embed) existing.signal.hasEmbed = true;
      if (opts.recip) existing.signal.isReciprocal = true;
      if (opts.cocit) existing.signal.cocitationScore = Math.min(1, existing.signal.cocitationScore + opts.cocit);
      if (opts.tagCos) existing.signal.tagIdfCosine = Math.min(1, existing.signal.tagIdfCosine + opts.tagCos);
      if (opts.sem) existing.signal.semanticCosine = Math.min(1, existing.signal.semanticCosine + opts.sem);
      if (relType !== EdgeRelationType.GENERAL && existing.relType === EdgeRelationType.GENERAL) {
        existing.relType = relType;
      }
    }
  };

  // Estructuras de índice ontológico para enlazado semántico real
  const macroMocIdx = new Int32Array(domCount);
  const subMocIdx = new Int32Array(totalSubs);
  const subConcepts: number[][] = Array.from({ length: totalSubs }, () => []);
  const subEntityIdx = new Int32Array(totalSubs);
  const subProjects: number[][] = Array.from({ length: totalSubs }, () => []);
  const subSyntheses: number[][] = Array.from({ length: totalSubs }, () => []);
  const subLeafNotes: number[][] = Array.from({ length: totalSubs }, () => []);
  const domMembers: number[][] = Array.from({ length: domCount }, () => []);

  const pushRealNode = (
    domIdx: number,
    subIdx: number,
    noteClass: NoteClassType,
    label: string,
    tags: string[],
    dens: number,
    rec: number,
    isHub = false,
    isPer = false,
  ): number => {
    const idx = nodes.length;
    randomSpherePos(idx, 118);
    domOf[idx] = domIdx;
    subOf[idx] = subIdx;
    infoDensity[idx] = dens;
    recency[idx] = rec;
    if (isHub) nodeFlags[idx] = NodeFlag.HUB;
    if (isPer) nodeAuxFlags[idx] = AuxNodeFlag.PERIPHERAL;
    domMembers[domIdx]!.push(idx);
    nodes.push({
      index: idx,
      id: `${noteClass}:${idx + 1}`,
      label,
      clusterId: domIdx,
      noteClass,
      domain: SEMANTIC_DOMAINS[domIdx]!.label,
      tags,
      degree: 0,
      isHub,
      recency: rec,
      infoDensity: dens,
    });
    return idx;
  };

  // 1. Macro-MOCs (14 ejes de dominio)
  for (let d = 0; d < domCount && nodes.length < realCount; d++) {
    const dom = SEMANTIC_DOMAINS[d]!;
    macroMocIdx[d] = pushRealNode(
      d,
      d * subPerDom,
      'moc',
      `MOC · ${dom.label}`,
      [`dom/${dom.id}`, 'fmt/mapa', 'rev/evergreen'],
      0.94 + rng() * 0.06,
      0.78 + rng() * 0.22,
      true,
    );
  }

  // 2. Sub-Area MOCs (56 centros mesoscópicos de sub-dominio)
  for (let d = 0; d < domCount; d++) {
    const dom = SEMANTIC_DOMAINS[d]!;
    for (let s = 0; s < subPerDom && nodes.length < realCount; s++) {
      const subId = d * subPerDom + s;
      const spec = dom.subAreas[s]!;
      const idx = pushRealNode(
        d,
        subId,
        'moc',
        `MOC · ${spec.label}`,
        [`dom/${dom.id}`, `sub/${spec.tag}`, 'fmt/mapa', 'rev/evergreen'],
        0.80 + rng() * 0.12,
        0.65 + rng() * 0.32,
        true,
      );
      subMocIdx[subId] = idx;
      addLink(idx, macroMocIdx[d]!, EdgeRelationType.PARENT, {
        explicit: true,
        embed: true,
        recip: true,
        tagCos: 0.72,
      });
    }
  }

  // 3. Conceptos atómicos nombrados (168 núcleos conceptuales reales, 3 por sub-área)
  for (let d = 0; d < domCount; d++) {
    const dom = SEMANTIC_DOMAINS[d]!;
    for (let s = 0; s < subPerDom; s++) {
      const subId = d * subPerDom + s;
      const spec = dom.subAreas[s]!;
      for (let c = 0; c < spec.concepts.length && nodes.length < realCount; c++) {
        const cLabel = spec.concepts[c]!;
        const idx = pushRealNode(
          d,
          subId,
          'concept',
          cLabel,
          [`dom/${dom.id}`, `sub/${spec.tag}`, 'fmt/concepto', c === 0 ? 'rev/evergreen' : 'rev/curated'],
          0.66 + rng() * 0.22,
          0.42 + rng() * 0.56,
          c === 0,
        );
        subConcepts[subId]!.push(idx);
        addLink(idx, subMocIdx[subId]!, EdgeRelationType.PARENT, {
          explicit: true,
          recip: true,
          tagCos: 0.68,
        });
      }
      // Enlace conceptual intra-subárea (triángulo cohesivo real)
      const list = subConcepts[subId]!;
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          addLink(list[i]!, list[j]!, EdgeRelationType.RELATED, {
            explicit: true,
            recip: true,
            cocit: 0.52,
            tagCos: 0.64,
          });
        }
      }
    }
  }

  // 4. Entidades transversales reales (56 herramientas, autores y marcos)
  for (let d = 0; d < domCount; d++) {
    const dom = SEMANTIC_DOMAINS[d]!;
    for (let s = 0; s < subPerDom && nodes.length < realCount; s++) {
      const subId = d * subPerDom + s;
      const spec = dom.subAreas[s]!;
      const idx = pushRealNode(
        d,
        subId,
        'entity',
        spec.entity,
        [`dom/${dom.id}`, `sub/${spec.tag}`, 'fmt/entidad', 'rev/curated'],
        0.62 + rng() * 0.22,
        0.50 + rng() * 0.48,
        false,
      );
      subEntityIdx[subId] = idx;
      const concepts = subConcepts[subId]!;
      if (concepts.length > 0) {
        addLink(idx, concepts[0]!, EdgeRelationType.ENTITIES, { explicit: true, recip: true, tagCos: 0.55 });
        if (concepts.length > 1) {
          addLink(idx, concepts[1]!, EdgeRelationType.ENTITIES, { explicit: true, cocit: 0.35, tagCos: 0.45 });
        }
      }
      // Puente orgánico hacia un concepto de dominio afín (entidad usada en 2 disciplinas)
      const affDom = dom.affinities[s % dom.affinities.length]!;
      const affSub = affDom * subPerDom + (s % subPerDom);
      const affConcepts = subConcepts[affSub]!;
      if (affConcepts.length > 0) {
        addLink(idx, affConcepts[0]!, EdgeRelationType.ENTITIES, { explicit: true, cocit: 0.28, sem: 0.38 });
      }
    }
  }

  // 5. Proyectos multidisciplinarios (24 núcleos articuladores de 2-4 sub-áreas)
  for (let p = 0; p < SEMANTIC_PROJECTS.length && nodes.length < realCount; p++) {
    const proj = SEMANTIC_PROJECTS[p]!;
    const [d0, s0] = proj.members[0]!;
    const dom0 = SEMANTIC_DOMAINS[d0]!;
    const sub0 = dom0.subAreas[s0]!;
    const tags = [`dom/${dom0.id}`, `sub/${sub0.tag}`, 'fmt/proyecto', 'rev/evergreen'];
    if (proj.members.length > 1) {
      const [d1, s1] = proj.members[1]!;
      tags.push(`sub/${SEMANTIC_DOMAINS[d1]!.subAreas[s1]!.tag}`);
    }
    const idx = pushRealNode(
      d0,
      d0 * subPerDom + s0,
      'project',
      proj.label,
      tags,
      0.80 + rng() * 0.16,
      0.72 + rng() * 0.28,
      true,
    );
    for (let m = 0; m < proj.members.length; m++) {
      const [md, ms] = proj.members[m]!;
      const subId = md * subPerDom + ms;
      subProjects[subId]!.push(idx);
      const concepts = subConcepts[subId]!;
      if (concepts.length > 0) {
        addLink(idx, concepts[m % concepts.length]!, EdgeRelationType.PROJECT, {
          explicit: true,
          embed: m === 0,
          recip: true,
          tagCos: 0.50,
        });
      }
      const ent = subEntityIdx[subId]!;
      if (ent > 0 && m < 2) {
        addLink(idx, ent, EdgeRelationType.ENTITIES, { explicit: true, tagCos: 0.38 });
      }
    }
  }

  // 6. Síntesis / Ensayos / Decisiones puente (2 por sub-área = ~112 núcleos de síntesis)
  const synthPrefixes = ['Síntesis:', 'Ensayo:', 'Decisión:', 'Marco:', 'Contraste:', 'Tesis:'];
  for (let d = 0; d < domCount; d++) {
    const dom = SEMANTIC_DOMAINS[d]!;
    for (let s = 0; s < subPerDom; s++) {
      const subId = d * subPerDom + s;
      const spec = dom.subAreas[s]!;
      const concepts = subConcepts[subId]!;
      for (let k = 0; k < 2 && nodes.length < realCount; k++) {
        const affDom = dom.affinities[(s + k) % dom.affinities.length]!;
        const affSub = affDom * subPerDom + ((s + k) % subPerDom);
        const affSpec = SEMANTIC_DOMAINS[affDom]!.subAreas[(s + k) % subPerDom]!;
        const prefix = synthPrefixes[(subId * 2 + k) % synthPrefixes.length]!;
        const label =
          k === 0
            ? `${prefix} ${spec.label}`
            : `${prefix} ${spec.concepts[0]} × ${affSpec.concepts[0]}`;
        const tags =
          k === 0
            ? [`dom/${dom.id}`, `sub/${spec.tag}`, 'fmt/sintesis', 'rev/destilado']
            : [`dom/${dom.id}`, `sub/${spec.tag}`, `sub/${affSpec.tag}`, 'fmt/sintesis', 'rev/curated'];

        const idx = pushRealNode(
          d,
          subId,
          'synthesis',
          label,
          tags,
          0.64 + rng() * 0.22,
          0.52 + rng() * 0.45,
          false,
        );
        subSyntheses[subId]!.push(idx);

        for (let ci = 0; ci < concepts.length; ci++) {
          if (ci < 2 || k === 0) {
            addLink(idx, concepts[ci]!, EdgeRelationType.CONCEPTS, {
              explicit: true,
              recip: ci === 0,
              cocit: 0.45,
              tagCos: 0.62,
            });
          }
        }
        // Enlace inter-subárea o tensión dialéctica (`CONTRADICTS`)
        const affConcepts = subConcepts[affSub]!;
        if (affConcepts.length > 0) {
          const isTension = k === 1 && subId % 5 === 0;
          addLink(idx, affConcepts[0]!, isTension ? EdgeRelationType.CONTRADICTS : EdgeRelationType.RELATED, {
            explicit: true,
            cocit: 0.34,
            sem: 0.48,
          });
        }
      }
    }
  }

  // 7. Masa viva de conocimiento: `source_chat` (~66%) y `personal_note` (~34%) ancladas a las 56 sub-áreas
  // Distribución heterogénea realista (ley de potencias suave entre sub-áreas para crear constelaciones de distintos tamaños)
  const subWeights = new Float64Array(totalSubs);
  let subWeightSum = 0;
  for (let s = 0; s < totalSubs; s++) {
    const w = 0.45 + Math.pow(rng(), 1.45) * 1.95;
    subWeights[s] = w;
    subWeightSum += w;
  }
  const pickWeightedSub = (): number => {
    let r = rng() * subWeightSum;
    for (let s = 0; s < totalSubs; s++) {
      r -= subWeights[s]!;
      if (r <= 0) return s;
    }
    return totalSubs - 1;
  };

  const personalFormats = ['fmt/reflexion', 'fmt/diario', 'fmt/poesia', 'fmt/aforismo'] as const;
  const remainingReal = realCount - nodes.length;

  for (let k = 0; k < remainingReal; k++) {
    const subId = pickWeightedSub();
    const domIdx = Math.floor(subId / subPerDom);
    const localSub = subId % subPerDom;
    const dom = SEMANTIC_DOMAINS[domIdx]!;
    const spec = dom.subAreas[localSub]!;
    const concepts = subConcepts[subId]!;
    const syntheses = subSyntheses[subId]!;
    const projects = subProjects[subId]!;
    const prevLeaves = subLeafNotes[subId]!;

    // Dominios introspectivos tienen mayor proporción de escritos personales (`personal_note`)
    const personalProb =
      domIdx === 10 || domIdx === 11 || domIdx === 5
        ? 0.62
        : domIdx === 12 || domIdx === 13 || domIdx === 7
          ? 0.38
          : 0.22;
    const isPersonal = rng() < personalProb;
    const isPer = rng() > 0.93;
    const noteClass: NoteClassType = isPersonal ? 'personal_note' : 'source_chat';

    const fmtTag = isPersonal
      ? personalFormats[(k + localSub) % personalFormats.length]!
      : dom.formats[(k + localSub) % dom.formats.length]!;
    const revTag = isPer ? 'rev/pendiente' : rng() < 0.28 ? 'rev/destilado' : 'rev/curated';

    const primaryConceptIdx = concepts.length > 0 ? concepts[k % concepts.length]! : subMocIdx[subId]!;
    const primaryConceptLabel = nodes[primaryConceptIdx]?.label ?? spec.label;
    const titlePrefixes = CHAT_TITLES_BY_FMT[fmtTag] ?? ['Nota sobre'];
    const titlePrefix = titlePrefixes[k % titlePrefixes.length]!;
    const label = `${titlePrefix} ${primaryConceptLabel} #${k + 1}`;

    const tags = [`dom/${dom.id}`, `sub/${spec.tag}`, fmtTag, revTag];
    // 18% de notas cruzan orgánicamente una sub-área vecina del mismo dominio o dominio afín
    let bridgeSubId = -1;
    if (!isPer && rng() < 0.18) {
      if (rng() < 0.55) {
        bridgeSubId = domIdx * subPerDom + ((localSub + 1 + Math.floor(rng() * 3)) % subPerDom);
      } else {
        const affDom = dom.affinities[Math.floor(rng() * dom.affinities.length)]!;
        bridgeSubId = affDom * subPerDom + Math.floor(rng() * subPerDom);
      }
      const bDom = Math.floor(bridgeSubId / subPerDom);
      const bSpec = SEMANTIC_DOMAINS[bDom]!.subAreas[bridgeSubId % subPerDom]!;
      tags.push(`sub/${bSpec.tag}`);
    }

    const dens = isPer ? 0.08 + rng() * 0.14 : isPersonal ? 0.24 + rng() * 0.42 : 0.20 + rng() * 0.46;
    const rec = Math.pow(rng(), 0.92);
    const idx = pushRealNode(domIdx, subId, noteClass, label, tags, dens, rec, false, isPer);

    // Enlace semántico primario al concepto atómico (ancla el nodo a su constelación meso)
    addLink(idx, primaryConceptIdx, EdgeRelationType.CONCEPTS, {
      explicit: true,
      recip: !isPer && rng() < 0.25,
      tagCos: 0.68,
    });

    if (!isPer) {
      // Segundo concepto de la sub-área (co-ocurrencia temática)
      if (concepts.length > 1 && rng() < 0.48) {
        const c2 = concepts[(k + 1) % concepts.length]!;
        addLink(idx, c2, EdgeRelationType.CONCEPTS, { explicit: true, cocit: 0.42, tagCos: 0.52 });
      }

      // Entidad utilizada o citada
      const ent = subEntityIdx[subId]!;
      if (ent > 0 && rng() < 0.34) {
        addLink(idx, ent, EdgeRelationType.ENTITIES, { explicit: true, tagCos: 0.44 });
      }

      // Vinculación a proyecto activo si la sub-área participa en alguno
      if (projects.length > 0 && rng() < 0.28) {
        const pr = projects[k % projects.length]!;
        addLink(idx, pr, EdgeRelationType.PROJECT, { explicit: true, tagCos: 0.48 });
      }

      // Cita en síntesis local (`SOURCES`)
      if (syntheses.length > 0 && rng() < 0.24) {
        const syn = syntheses[k % syntheses.length]!;
        addLink(syn, idx, EdgeRelationType.SOURCES, { explicit: true, cocit: 0.38, tagCos: 0.50 });
      }

      // Continuidad longitudinal (`CONTINUES`) con una nota reciente de la misma sub-área
      if (prevLeaves.length > 0 && rng() < 0.42) {
        const lookback = Math.min(prevLeaves.length, 1 + Math.floor(rng() * 5));
        const prevIdx = prevLeaves[prevLeaves.length - lookback]!;
        addLink(idx, prevIdx, EdgeRelationType.CONTINUES, {
          explicit: true,
          recip: rng() < 0.22,
          cocit: 0.48,
          tagCos: 0.60,
        });
      }

      // Co-citación / vecino semántico local dentro de la misma sub-área
      if (prevLeaves.length > 3 && rng() < 0.36) {
        const peer = prevLeaves[Math.floor(rng() * prevLeaves.length)]!;
        addLink(idx, peer, EdgeRelationType.RELATED, {
          explicit: false,
          cocit: 0.45 + rng() * 0.42,
          tagCos: 0.52 + rng() * 0.36,
        });
      }

      // Puente inter-subárea / inter-dominio coherente
      if (bridgeSubId >= 0) {
        const bConcepts = subConcepts[bridgeSubId]!;
        const bTarget =
          bConcepts.length > 0
            ? bConcepts[Math.floor(rng() * bConcepts.length)]!
            : subMocIdx[bridgeSubId]!;
        const isContra = rng() < 0.08;
        addLink(idx, bTarget, isContra ? EdgeRelationType.CONTRADICTS : EdgeRelationType.RELATED, {
          explicit: true,
          cocit: 0.26,
          sem: 0.42,
        });
      }
    }

    prevLeaves.push(idx);
  }

  // 8. Conceptos Futuros `[[?]]` (enjambre exterior con física estrictamente asimétrica)
  const futureStart = nodes.length;
  for (let f = futureStart; f < totalNodes; f++) {
    const subId = (f - futureStart) % totalSubs;
    const domIdx = Math.floor(subId / subPerDom);
    const dom = SEMANTIC_DOMAINS[domIdx]!;
    const spec = dom.subAreas[subId % subPerDom]!;

    randomSpherePos(f, 205, 165);
    domOf[f] = domIdx;
    subOf[f] = subId;
    nodeFlags[f] = NodeFlag.FUTURE;
    infoDensity[f] = 0.08;
    recency[f] = 0.92;

    nodes.push({
      index: f,
      id: `future:${f - futureStart + 1}`,
      label: `[[? ${spec.label} #${f - futureStart + 1}]]`,
      clusterId: 15,
      noteClass: 'future_concept',
      domain: 'Futuros',
      tags: ['#futuro'],
      degree: 0,
      isFuture: true,
      recency: 0.92,
      infoDensity: 0.08,
    });

    const pool = subLeafNotes[subId]!.length > 0 ? subLeafNotes[subId]! : domMembers[domIdx]!;
    const invokers = 1 + (rng() < 0.5 ? 1 : 0);
    for (let j = 0; j < invokers && pool.length > 0; j++) {
      const src = pool[Math.floor(rng() * pool.length)]!;
      addLink(src, f, EdgeRelationType.CONCEPTS, { explicit: false, isFuture: true });
    }
  }

  // Esparsificar señales compuestas preservando las relaciones tipadas exactas
  const rawSignals: RawPairSignal[] = [];
  const relByPairKey = new Map<number, EdgeRelationTypeValue>();
  pairMap.forEach((meta, key) => {
    rawSignals.push(meta.signal);
    relByPairKey.set(key, meta.relType);
  });

  const sparsified = sparsifyCompositeEdges(totalNodes, rawSignals);
  const buffers = allocateSimulationBuffers(totalNodes, sparsified.length, 16);

  buffers.nodePositions.set(initialPos);
  buffers.nodeFlags.set(nodeFlags);
  buffers.nodeAuxFlags.set(nodeAuxFlags);
  buffers.nodeInfoDensity.set(infoDensity);
  buffers.nodeRecency.set(recency);

  for (let i = 0; i < totalNodes; i++) {
    buffers.nodeClusterIds[i] = nodes[i]!.clusterId;
  }

  const edges: GraphEdge[] = new Array(sparsified.length);
  for (let e = 0; e < sparsified.length; e++) {
    const item = sparsified[e]!;
    const u = item.source < item.target ? item.source : item.target;
    const v = item.source < item.target ? item.target : item.source;
    const relType: EdgeRelationTypeValue =
      relByPairKey.get(u * totalNodes + v) ?? EdgeRelationType.GENERAL;

    buffers.edgeSources[e] = item.source;
    buffers.edgeTargets[e] = item.target;
    buffers.edgeWeights[e] = item.weight;
    buffers.edgeKindFlags[e] = item.kindFlags;
    buffers.edgeRelationType[e] = relType;
    edges[e] = {
      index: e,
      sourceIndex: item.source,
      targetIndex: item.target,
      weight: item.weight,
      kindFlags: item.kindFlags,
      relationType: relType,
    };
  }

  const csrData = buildCsrAndMasses(
    totalNodes,
    buffers.edgeSources,
    buffers.edgeTargets,
    buffers.edgeWeights,
    buffers.edgeKindFlags,
    buffers.nodeFlags,
    buffers.nodeInfoDensity,
  );
  buffers.nodeMasses.set(csrData.masses);
  buffers.nodeRadii.set(csrData.radii);

  let maxDeg = 1;
  for (let i = 0; i < totalNodes; i++) {
    const deg = csrData.degrees[i]!;
    nodes[i]!.degree = deg;
    if (deg > maxDeg) maxDeg = deg;
  }
  for (let i = 0; i < totalNodes; i++) {
    buffers.nodeWeights[i] = csrData.degrees[i]! / maxDeg;
  }
  promoteOntologicalNuclei(nodes, buffers, csrData.degrees);

  const palette = DEFAULT_THEME_CONFIG.defaultClusterPalette;
  const clusters: FieldCluster[] = SEMANTIC_DOMAINS.map((dom, k) => {
    const hex = palette[k % palette.length] ?? '#38BDF8';
    const rgb = hexToRgbNormalized(hex);
    buffers.clusterColorsRgb[k * 3] = rgb[0];
    buffers.clusterColorsRgb[k * 3 + 1] = rgb[1];
    buffers.clusterColorsRgb[k * 3 + 2] = rgb[2];
    return {
      index: k,
      id: `topic:${dom.id}`,
      label: dom.label,
      sourceType: 'mixed',
      colorHex: hex,
      colorRgb: rgb,
      centroid: [0, 0, 0],
      attractorStrength: 0,
      radius: 30,
      memberCount: domMembers[k]?.length ?? 0,
      enabled: true,
      roiSelected: false,
    };
  });

  const baseDataset: GraphDataset = {
    schemaVersion: 1,
    datasetId: `sandbox:organic:${totalNodes}:${seed}`,
    nodes,
    edges,
    clusters,
    buffers,
    csr: csrData.full,
    generatedAt: Date.now(),
  };

  return materializeTagNodes(baseDataset, tagOpts);
}

export interface IncrementalInjectionResult {
  dataset: GraphDataset;
  modifiedNodeIndices: Uint32Array;
  newNodeStartIndex: number;
}

/**
 * Inyecta `+addCount` notas nuevas en un dataset existente respetando posiciones previas
 * (inicialización en baricentro ponderado de vecinos existentes + flag `NEWLY_INJECTED`).
 */
export function injectIncrementalNotes(
  prev: GraphDataset,
  addCount = 50,
): IncrementalInjectionResult {
  const rng = createDeterministicRng((Date.now() & 0xffffffff) ^ prev.buffers.nodeCount);
  const oldB = prev.buffers;
  const oldN = oldB.nodeCount;
  const newN = oldN + addCount;

  // Índices de nodos reales existentes para conectar notas nuevas
  const realIndices: number[] = [];
  for (let i = 0; i < oldN; i++) {
    if (((oldB.nodeFlags[i] ?? 0) & NodeFlag.FUTURE) === 0) {
      realIndices.push(i);
    }
  }
  const safeReal = realIndices.length > 0 ? realIndices : [0];

  const addedEdges: GraphEdge[] = [];
  const modifiedSet = new Set<number>();
  const newNodes: GraphNode[] = prev.nodes.map((n) => ({ ...n }));

  const extraPos = new Float32Array(addCount * 3);
  const extraFlags = new Uint8Array(addCount);
  const extraAux = new Uint8Array(addCount);
  const extraCluster = new Uint32Array(addCount);
  const extraInfo = new Float32Array(addCount);
  const extraRec = new Float32Array(addCount);

  const clusterCount = Math.max(1, prev.clusters.length);

  for (let k = 0; k < addCount; k++) {
    const idx = oldN + k;
    modifiedSet.add(idx);
    extraAux[k] = AuxNodeFlag.NEWLY_INJECTED;
    extraInfo[k] = 0.30 + rng() * 0.55;
    extraRec[k] = 0.98;

    const role = rng();
    const links: Array<{ target: number; weight: number }> = [];

    if (role < 0.65) {
      const anchor = safeReal[Math.floor(rng() * safeReal.length)]!;
      links.push({ target: anchor, weight: 0.72 + rng() * 0.22 });
      if (prev.csr) {
        const s = prev.csr.offsets[anchor]!;
        const e = prev.csr.offsets[anchor + 1]!;
        if (e > s) {
          const nb = prev.csr.neighbors[s]!;
          if (((oldB.nodeFlags[nb] ?? 0) & NodeFlag.FUTURE) === 0) {
            links.push({ target: nb, weight: 0.56 + rng() * 0.24 });
          }
        }
      }
      extraCluster[k] = oldB.nodeClusterIds[anchor]!;
    } else if (role < 0.88) {
      const a = safeReal[Math.floor(rng() * safeReal.length)]!;
      const b = safeReal[Math.floor(rng() * safeReal.length)]!;
      links.push({ target: a, weight: 0.64 }, { target: b, weight: 0.60 });
      extraFlags[k] = NodeFlag.BRIDGE;
      extraCluster[k] = oldB.nodeClusterIds[a]!;
    } else {
      extraAux[k] = extraAux[k]! | AuxNodeFlag.PERIPHERAL;
      extraCluster[k] = Math.floor(rng() * clusterCount);
    }

    if (links.length > 0) {
      let bx = 0;
      let by = 0;
      let bz = 0;
      let wSum = 0;
      for (let j = 0; j < links.length; j++) {
        const lk = links[j]!;
        bx += oldB.nodePositions[lk.target * 3]! * lk.weight;
        by += oldB.nodePositions[lk.target * 3 + 1]! * lk.weight;
        bz += oldB.nodePositions[lk.target * 3 + 2]! * lk.weight;
        wSum += lk.weight;
        modifiedSet.add(lk.target);
        addedEdges.push({
          index: 0,
          sourceIndex: idx,
          targetIndex: lk.target,
          weight: lk.weight,
          kindFlags: EdgeKindFlag.EXPLICIT_LINK,
        });
      }
      extraPos[k * 3] = bx / wSum + (rng() - 0.5) * 3.0;
      extraPos[k * 3 + 1] = by / wSum + (rng() - 0.5) * 3.0;
      extraPos[k * 3 + 2] = bz / wSum + (rng() - 0.5) * 3.0;
    } else {
      const cid = extraCluster[k]!;
      const cx = oldB.clusterCentroids[cid * 3] ?? 0;
      const cy = oldB.clusterCentroids[cid * 3 + 1] ?? 0;
      const cz = oldB.clusterCentroids[cid * 3 + 2] ?? 0;
      extraPos[k * 3] = cx + (rng() - 0.5) * 55;
      extraPos[k * 3 + 1] = cy + (rng() - 0.5) * 55;
      extraPos[k * 3 + 2] = cz + (rng() - 0.5) * 55;
    }

    newNodes.push({
      index: idx,
      id: `note:inc:${idx + 1}`,
      label: `Nueva Nota #${idx + 1}`,
      clusterId: extraCluster[k]!,
      domain: prev.clusters[extraCluster[k]!]?.label ?? 'Emergente',
      tags: ['#nueva'],
      degree: links.length,
      isBridge: (extraFlags[k]! & NodeFlag.BRIDGE) !== 0,
      recency: extraRec[k],
      infoDensity: extraInfo[k],
    });
  }

  const allEdges = [...prev.edges, ...addedEdges].sort((a, b) => b.weight - a.weight);
  const newE = allEdges.length;
  const buffers = allocateSimulationBuffers(newN, newE, Math.max(16, prev.clusters.length));

  buffers.nodePositions.set(oldB.nodePositions, 0);
  buffers.nodePositions.set(extraPos, oldN * 3);

  buffers.nodeFlags.set(oldB.nodeFlags, 0);
  buffers.nodeFlags.set(extraFlags, oldN);

  for (let i = 0; i < oldN; i++) {
    buffers.nodeAuxFlags[i] = oldB.nodeAuxFlags[i]! & ~AuxNodeFlag.NEWLY_INJECTED;
  }
  buffers.nodeAuxFlags.set(extraAux, oldN);

  buffers.nodeClusterIds.set(oldB.nodeClusterIds, 0);
  buffers.nodeClusterIds.set(extraCluster, oldN);

  buffers.nodeClusterL0.set(oldB.nodeClusterL0, 0);
  buffers.nodeInfoDensity.set(oldB.nodeInfoDensity, 0);
  buffers.nodeInfoDensity.set(extraInfo, oldN);

  buffers.nodeRecency.set(oldB.nodeRecency, 0);
  buffers.nodeRecency.set(extraRec, oldN);

  buffers.clusterCentroids.set(
    oldB.clusterCentroids.subarray(0, Math.min(oldB.clusterCentroids.length, buffers.clusterCentroids.length)),
  );
  buffers.clusterColorsRgb.set(
    oldB.clusterColorsRgb.subarray(0, Math.min(oldB.clusterColorsRgb.length, buffers.clusterColorsRgb.length)),
  );

  for (let e = 0; e < newE; e++) {
    const edge = allEdges[e]!;
    edge.index = e;
    buffers.edgeSources[e] = edge.sourceIndex;
    buffers.edgeTargets[e] = edge.targetIndex;
    buffers.edgeWeights[e] = edge.weight;
    buffers.edgeKindFlags[e] = edge.kindFlags;
  }

  const csrData = buildCsrAndMasses(
    newN,
    buffers.edgeSources,
    buffers.edgeTargets,
    buffers.edgeWeights,
    buffers.edgeKindFlags,
    buffers.nodeFlags,
    buffers.nodeInfoDensity,
  );
  buffers.nodeMasses.set(csrData.masses);
  buffers.nodeRadii.set(csrData.radii);

  let maxDeg = 1;
  for (let i = 0; i < newN; i++) {
    newNodes[i]!.degree = csrData.degrees[i]!;
    if (csrData.degrees[i]! > maxDeg) maxDeg = csrData.degrees[i]!;
  }
  for (let i = 0; i < newN; i++) {
    buffers.nodeWeights[i] = csrData.degrees[i]! / maxDeg;
  }

  return {
    dataset: {
      schemaVersion: prev.schemaVersion,
      datasetId: prev.datasetId,
      nodes: newNodes,
      edges: allEdges,
      clusters: prev.clusters.map((c) => ({ ...c })),
      buffers,
      csr: csrData.full,
      generatedAt: Date.now(),
    },
    modifiedNodeIndices: Uint32Array.from(modifiedSet),
    newNodeStartIndex: oldN,
  };
}

interface RawJsonNode {
  id?: string | number;
  label?: string;
  title?: string;
  name?: string;
  class?: string;
  domain?: string;
  folder?: string;
  tags?: string[];
  created?: string;
  updated?: string;
  recency?: number;
  infoDensity?: number;
  isFuture?: boolean;
  unresolved?: boolean;
  x?: number;
  y?: number;
  z?: number;
}

interface RawJsonEdge {
  source?: string | number;
  target?: string | number;
  from?: string | number;
  to?: string | number;
  predicate?: string;
  weight?: number;
  bidirectional?: boolean;
  embed?: boolean;
}

interface RawJsonGraph {
  nodes?: RawJsonNode[];
  edges?: RawJsonEdge[];
  links?: RawJsonEdge[];
}

/**
 * Importa un archivo `.json` arrastrado (Drag & Drop) con formato `{ nodes, edges | links }`
 * hacia un `GraphDataset` listo para el motor topológico v5.
 */
export function parseJsonGraphDataset(
  rawText: string,
  fileName: string,
  tagOpts: TagNodeExperimentOptions = { mode: 'classic', edgeWeight: 0.65, hideSources: false },
): DatasetWithTagStats {
  const parsed = JSON.parse(rawText) as RawJsonGraph;
  if (!parsed || !Array.isArray(parsed.nodes) || parsed.nodes.length === 0) {
    throw new Error('El JSON debe contener un arreglo no vacío "nodes".');
  }

  const rawEdges = Array.isArray(parsed.edges)
    ? parsed.edges
    : Array.isArray(parsed.links)
      ? parsed.links
      : [];

  const filteredRawNodes = tagOpts.hideSources
    ? parsed.nodes.filter((rn) => rn.class !== 'source_chat')
    : parsed.nodes;

  if (filteredRawNodes.length === 0) {
    throw new Error('No quedaron nodos tras aplicar el filtro de fuentes.');
  }

  const rng = createDeterministicRng(202699);
  const N = filteredRawNodes.length;
  const idToIndex = new Map<string, number>();
  const nodes: GraphNode[] = [];
  const nodeFlags = new Uint8Array(N);
  const nodeAuxFlags = new Uint8Array(N);
  const infoDensity = new Float32Array(N);
  const recency = new Float32Array(N);
  const positions = new Float32Array(N * 3);

  // Calcular rango temporal real si el JSON trae fechas ISO (`created` / `updated`)
  let minTs = Infinity;
  let maxTs = -Infinity;
  const rawTs = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const rn = filteredRawNodes[i]!;
    const iso = rn.updated ?? rn.created;
    if (typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}/.test(iso)) {
      const t = Date.parse(iso);
      if (Number.isFinite(t)) {
        rawTs[i] = t;
        if (t < minTs) minTs = t;
        if (t > maxTs) maxTs = t;
      }
    }
  }
  const tsSpan = maxTs > minTs ? maxTs - minTs : 1;

  for (let i = 0; i < N; i++) {
    const rn = filteredRawNodes[i]!;
    const id = String(rn.id ?? `n-${i}`);
    idToIndex.set(id, i);
    const label = String(rn.label ?? rn.title ?? rn.name ?? id);
    const isFut = Boolean(rn.isFuture || rn.unresolved);
    if (isFut) nodeFlags[i] = NodeFlag.FUTURE;

    infoDensity[i] = typeof rn.infoDensity === 'number' ? Math.max(0, Math.min(1, rn.infoDensity)) : 0.35;
    recency[i] =
      typeof rn.recency === 'number'
        ? Math.max(0, Math.min(1, rn.recency))
        : rawTs[i]! > 0
          ? (rawTs[i]! - minTs) / tsSpan
          : 0.5;

    if (typeof rn.x === 'number' && typeof rn.y === 'number' && typeof rn.z === 'number') {
      positions[i * 3] = rn.x;
      positions[i * 3 + 1] = rn.y;
      positions[i * 3 + 2] = rn.z;
    } else {
      const u = rng() * 2 - 1;
      const th = rng() * Math.PI * 2;
      const rp = Math.sqrt(Math.max(0, 1 - u * u));
      const r = (isFut ? 165 : 110) * Math.cbrt(rng());
      positions[i * 3] = Math.cos(th) * rp * r;
      positions[i * 3 + 1] = u * r;
      positions[i * 3 + 2] = Math.sin(th) * rp * r;
    }

    nodes.push({
      index: i,
      id,
      label,
      clusterId: isFut ? 15 : 0,
      noteClass: normalizeNoteClass(rn.class, isFut, rn.domain ?? rn.folder),
      domain: rn.domain ?? rn.folder,
      tags: Array.isArray(rn.tags) ? rn.tags : undefined,
      degree: 0,
      isFuture: isFut,
      recency: recency[i],
      infoDensity: infoDensity[i],
    });
  }

  const edges: GraphEdge[] = [];
  for (let i = 0; i < rawEdges.length; i++) {
    const re = rawEdges[i]!;
    const sKey = re.source ?? re.from;
    const tKey = re.target ?? re.to;
    if (sKey === undefined || tKey === undefined) continue;
    const s = idToIndex.get(String(sKey));
    const t = idToIndex.get(String(tKey));
    if (s === undefined || t === undefined || s === t) continue;

    const isFut = ((nodeFlags[s]! | nodeFlags[t]!) & NodeFlag.FUTURE) !== 0;
    let kindFlags: number = isFut ? EdgeKindFlag.FUTURE_LINK : EdgeKindFlag.EXPLICIT_LINK;
    if (re.bidirectional) kindFlags |= EdgeKindFlag.BIDIRECTIONAL;
    if (re.embed) kindFlags |= EdgeKindFlag.EMBED;

    const weight =
      typeof re.weight === 'number' ? Math.max(0.05, Math.min(1, re.weight)) : isFut ? 0.22 : 0.68;

    const relType = mapPredicateToRelationType(re.predicate);
    edges.push({
      index: edges.length,
      sourceIndex: s,
      targetIndex: t,
      weight,
      kindFlags,
      relationType: relType,
    });
  }

  edges.sort((a, b) => b.weight - a.weight);
  const buffers = allocateSimulationBuffers(N, edges.length, 16);
  buffers.nodePositions.set(positions);
  buffers.nodeFlags.set(nodeFlags);
  buffers.nodeAuxFlags.set(nodeAuxFlags);
  buffers.nodeInfoDensity.set(infoDensity);
  buffers.nodeRecency.set(recency);

  for (let e = 0; e < edges.length; e++) {
    const edge = edges[e]!;
    edge.index = e;
    buffers.edgeSources[e] = edge.sourceIndex;
    buffers.edgeTargets[e] = edge.targetIndex;
    buffers.edgeWeights[e] = edge.weight;
    buffers.edgeKindFlags[e] = edge.kindFlags;
    buffers.edgeRelationType[e] = edge.relationType ?? EdgeRelationType.GENERAL;
  }

  const csrData = buildCsrAndMasses(
    N,
    buffers.edgeSources,
    buffers.edgeTargets,
    buffers.edgeWeights,
    buffers.edgeKindFlags,
    buffers.nodeFlags,
    buffers.nodeInfoDensity,
  );
  buffers.nodeMasses.set(csrData.masses);
  buffers.nodeRadii.set(csrData.radii);

  // Marcar nodos periféricos y promover centros ontológicos multi-escala (MOCs, Proyectos, Conceptos, Entidades, Síntesis y Top-2.5%)
  let maxDeg = 1;
  for (let i = 0; i < N; i++) {
    const d = csrData.degrees[i]!;
    nodes[i]!.degree = d;
    if (d > maxDeg) maxDeg = d;
    if (d <= 1 && (buffers.nodeFlags[i]! & NodeFlag.FUTURE) === 0) {
      buffers.nodeAuxFlags[i] = buffers.nodeAuxFlags[i]! | AuxNodeFlag.PERIPHERAL;
    }
  }
  for (let i = 0; i < N; i++) {
    buffers.nodeWeights[i] = csrData.degrees[i]! / maxDeg;
  }
  promoteOntologicalNuclei(nodes, buffers, csrData.degrees);

  const colorHex = DEFAULT_THEME_CONFIG.defaultClusterPalette[0] ?? '#38BDF8';
  const colorRgb = hexToRgbNormalized(colorHex);
  buffers.clusterColorsRgb[0] = colorRgb[0];
  buffers.clusterColorsRgb[1] = colorRgb[1];
  buffers.clusterColorsRgb[2] = colorRgb[2];

  const baseDataset: GraphDataset = {
    schemaVersion: 1,
    datasetId: `json:${fileName}:${Date.now()}`,
    nodes,
    edges,
    clusters: [
      {
        index: 0,
        id: 'leiden:0',
        label: 'Campo L1',
        sourceType: 'leiden',
        colorHex,
        colorRgb,
        centroid: [0, 0, 0],
        attractorStrength: 0,
        radius: 30,
        memberCount: N,
        enabled: true,
        roiSelected: false,
      },
    ],
    buffers,
    csr: csrData.full,
    generatedAt: Date.now(),
  };

  return materializeTagNodes(baseDataset, tagOpts);
}
