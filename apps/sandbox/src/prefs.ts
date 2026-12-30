import {
  DEFAULT_FILTER_STATE,
  DEFAULT_THEME_CONFIG,
  DEFAULT_TOPOLOGY_CONFIG,
  type ColorPaletteMode,
  type SphereStyle,
  type ToneMapperId,
  type VisualThemeId,
} from '@core-graph';

export const SANDBOX_PREFS_KEY = 'connectome3d.sandbox.prefs.v1';

export interface SandboxPrefs {
  // Motor / Física
  ka: number;
  kr: number;
  gamma1: number;
  thetaCold: number;
  ktax: number;
  smallClusterRadialScale: number;
  smallClusterCohesion: number;
  // Esferas & Tema / Paleta
  visualTheme: VisualThemeId;
  colorPalette: ColorPaletteMode;
  sphereStyle: SphereStyle;
  useAdditiveBlending: boolean;
  galaxiaEstelar: boolean;
  nodeSizeScale: number;
  hubScale: number;
  // Calibración lumínica & Red
  restBrightness: number;
  colorSaturation: number;
  opacity: number;
  edgeCurvature: number;
  edgeBundling: number;
  leafOrbit: number;
  edgeThinning: number;
  hubHierarchy: number;
  synapticPulse: number;
  holoRings: number;
  depthAttenuation: number;
  bloom: number;
  ambientVoid: number;
  toneMapper: ToneMapperId;
  edgeWidth: number;
  fogDensity: number;
  // Filtros / Toggles
  edgeBudget: number;
  minEdgeWeight: number;
  showLabels: boolean;
  lodDebug: boolean;
  breathing: boolean;
  showSynapticPulses: boolean;
}

const VALID_THEMES: ReadonlySet<string> = new Set<VisualThemeId>([
  'obsidian',
  'cosmic',
  'metallic',
  'blackhole',
]);

const VALID_PALETTES: ReadonlySet<string> = new Set<ColorPaletteMode>([
  'oklch',
  'cosmic',
  'metallic',
  'holo-neuronal',
  'sinapsis-bio',
]);

export function getDefaultSandboxPrefs(): SandboxPrefs {
  return {
    ka: DEFAULT_TOPOLOGY_CONFIG.ka,
    kr: DEFAULT_TOPOLOGY_CONFIG.kr,
    gamma1: DEFAULT_TOPOLOGY_CONFIG.gamma1,
    thetaCold: DEFAULT_TOPOLOGY_CONFIG.thetaCold,
    ktax: DEFAULT_TOPOLOGY_CONFIG.ktax,
    smallClusterRadialScale: DEFAULT_TOPOLOGY_CONFIG.smallClusterRadialScale,
    smallClusterCohesion: DEFAULT_TOPOLOGY_CONFIG.smallClusterCohesion,

    visualTheme: DEFAULT_THEME_CONFIG.visualTheme ?? 'cosmic',
    colorPalette: DEFAULT_THEME_CONFIG.colorPalette ?? 'cosmic',
    sphereStyle: DEFAULT_THEME_CONFIG.sphereStyle ?? 1,
    useAdditiveBlending: DEFAULT_THEME_CONFIG.useAdditiveBlending,
    galaxiaEstelar: DEFAULT_THEME_CONFIG.galaxiaEstelar ?? false,
    nodeSizeScale: DEFAULT_THEME_CONFIG.nodeSizeScale ?? 1.0,
    hubScale: DEFAULT_THEME_CONFIG.hubScale ?? 1.0,

    restBrightness: DEFAULT_THEME_CONFIG.restBrightness ?? 1.0,
    colorSaturation: DEFAULT_THEME_CONFIG.colorSaturation ?? 1.8,
    opacity: DEFAULT_THEME_CONFIG.opacity ?? 1.0,
    edgeCurvature: DEFAULT_THEME_CONFIG.edgeCurvature,
    edgeBundling: DEFAULT_THEME_CONFIG.edgeBundling ?? 0.9,
    leafOrbit: DEFAULT_THEME_CONFIG.leafOrbit ?? 0.0,
    edgeThinning: DEFAULT_THEME_CONFIG.edgeThinning ?? 1.0,
    hubHierarchy: DEFAULT_THEME_CONFIG.hubHierarchy ?? 0.6,
    synapticPulse: DEFAULT_THEME_CONFIG.synapticPulse ?? 0.45,
    holoRings: DEFAULT_THEME_CONFIG.holoRings ?? 0.5,
    depthAttenuation: DEFAULT_THEME_CONFIG.depthAttenuation ?? 0.45,
    bloom: DEFAULT_THEME_CONFIG.bloom ?? 0.4,
    ambientVoid: DEFAULT_THEME_CONFIG.ambientVoid ?? 0.38,
    toneMapper: DEFAULT_THEME_CONFIG.toneMapper ?? 'peak',
    edgeWidth: DEFAULT_THEME_CONFIG.edgeWidth ?? 1.18,
    fogDensity: DEFAULT_THEME_CONFIG.fogDensity ?? 0.49,

    edgeBudget: DEFAULT_FILTER_STATE.edgeBudget ?? 1.0,
    minEdgeWeight: DEFAULT_FILTER_STATE.minEdgeWeight,
    showLabels: DEFAULT_FILTER_STATE.showLabels,
    lodDebug: DEFAULT_THEME_CONFIG.lodDebug ?? false,
    breathing: DEFAULT_THEME_CONFIG.breathingAmplitude > 0,
    showSynapticPulses: DEFAULT_FILTER_STATE.showSynapticPulses,
  };
}

function clampNum(raw: unknown, min: number, max: number, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(max, raw));
}

function boolOr(raw: unknown, fallback: boolean): boolean {
  return typeof raw === 'boolean' ? raw : fallback;
}

function defaultStorage(): Storage | null {
  try {
    return typeof globalThis !== 'undefined' && 'localStorage' in globalThis
      ? globalThis.localStorage
      : null;
  } catch {
    return null;
  }
}

export function loadSandboxPrefs(storage: Pick<Storage, 'getItem'> | null = defaultStorage()): SandboxPrefs {
  const def = getDefaultSandboxPrefs();
  if (!storage) return def;
  try {
    const raw = storage.getItem(SANDBOX_PREFS_KEY);
    if (!raw) return def;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return def;

    const sphereRaw = typeof parsed.sphereStyle === 'number' ? Math.round(parsed.sphereStyle) : def.sphereStyle;
    const sphereStyle = (sphereRaw >= 0 && sphereRaw <= 5 ? sphereRaw : def.sphereStyle) as SphereStyle;

    return {
      ka: clampNum(parsed.ka, 0.2, 2.5, def.ka),
      kr: clampNum(parsed.kr, 4.0, 60.0, def.kr),
      gamma1: clampNum(parsed.gamma1, 0.35, 2.2, def.gamma1),
      thetaCold: clampNum(parsed.thetaCold, 0.45, 1.35, def.thetaCold),
      ktax: clampNum(parsed.ktax, 0.0, 0.12, def.ktax),
      smallClusterRadialScale: clampNum(parsed.smallClusterRadialScale, 0.25, 1.20, def.smallClusterRadialScale),
      smallClusterCohesion: clampNum(parsed.smallClusterCohesion, 0.50, 2.60, def.smallClusterCohesion),

      visualTheme:
        typeof parsed.visualTheme === 'string' && VALID_THEMES.has(parsed.visualTheme)
          ? (parsed.visualTheme as VisualThemeId)
          : def.visualTheme,
      colorPalette:
        typeof parsed.colorPalette === 'string' && VALID_PALETTES.has(parsed.colorPalette)
          ? (parsed.colorPalette as ColorPaletteMode)
          : def.colorPalette,
      sphereStyle,
      useAdditiveBlending: boolOr(parsed.useAdditiveBlending, def.useAdditiveBlending),
      galaxiaEstelar: boolOr(parsed.galaxiaEstelar, def.galaxiaEstelar),
      nodeSizeScale: clampNum(parsed.nodeSizeScale, 0.35, 2.2, def.nodeSizeScale),
      hubScale: clampNum(parsed.hubScale, 0.5, 1.8, def.hubScale),

      restBrightness: clampNum(parsed.restBrightness, 0.15, 1.0, def.restBrightness),
      colorSaturation: clampNum(parsed.colorSaturation, 0.8, 1.8, def.colorSaturation),
      opacity: clampNum(parsed.opacity, 0.3, 1.0, def.opacity),
      edgeCurvature: clampNum(parsed.edgeCurvature, 0.0, 2.6, def.edgeCurvature),
      edgeBundling: clampNum(parsed.edgeBundling, 0.0, 1.6, def.edgeBundling),
      leafOrbit: clampNum(parsed.leafOrbit, 0.0, 1.0, def.leafOrbit),
      edgeThinning: clampNum(parsed.edgeThinning, 0.0, 1.0, def.edgeThinning),
      hubHierarchy: clampNum(parsed.hubHierarchy, 0.0, 1.0, def.hubHierarchy),
      synapticPulse: clampNum(parsed.synapticPulse, 0.0, 1.0, def.synapticPulse),
      holoRings: clampNum(parsed.holoRings, 0.0, 1.0, def.holoRings),
      depthAttenuation: clampNum(parsed.depthAttenuation, 0.0, 1.0, def.depthAttenuation),
      bloom: clampNum(parsed.bloom, 0.0, 1.0, def.bloom),
      ambientVoid: clampNum(parsed.ambientVoid, 0.0, 1.0, def.ambientVoid),
      toneMapper: parsed.toneMapper === 'agx' ? 'agx' : def.toneMapper,
      edgeWidth: clampNum(parsed.edgeWidth, 0.3, 2.2, def.edgeWidth),
      fogDensity: clampNum(parsed.fogDensity, 0.0, 0.9, def.fogDensity),

      edgeBudget: clampNum(parsed.edgeBudget, 0.2, 1.0, def.edgeBudget),
      minEdgeWeight: clampNum(parsed.minEdgeWeight, 0.0, 0.9, def.minEdgeWeight),
      showLabels: boolOr(parsed.showLabels, def.showLabels),
      lodDebug: boolOr(parsed.lodDebug, def.lodDebug),
      breathing: boolOr(parsed.breathing, def.breathing),
      showSynapticPulses: boolOr(parsed.showSynapticPulses, def.showSynapticPulses),
    };
  } catch {
    return def;
  }
}

export function saveSandboxPrefs(
  prefs: SandboxPrefs,
  storage: Pick<Storage, 'setItem'> | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(SANDBOX_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Silenciar errores de cuota / modo privado
  }
}

export function clearSandboxPrefs(
  storage: Pick<Storage, 'removeItem'> | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.removeItem(SANDBOX_PREFS_KEY);
  } catch {
    // Silenciar errores de almacenamiento
  }
}
