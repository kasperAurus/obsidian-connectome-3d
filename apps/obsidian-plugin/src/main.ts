import type { ColorPaletteMode, FocusMode, LensMode, SphereStyle, ToneMapperId, VisualThemeId } from '@core-graph';
import { Plugin, type WorkspaceLeaf } from 'obsidian';
import { ConnectomeGraphView, VIEW_TYPE_CONNECTOME } from './view';

export interface ConnectomePluginSettings {
  // Esferas
  sphereStyle: SphereStyle;
  nodeSizeScale: number;
  hubScale: number;
  showLabels: boolean;
  lodDebug: boolean;
  // Red
  restBrightness: number;
  colorSaturation: number;
  opacity: number;
  useAdditiveBlending: boolean;
  edgeCurvature: number;
  edgeBundling: number;
  leafOrbit: number;
  edgeThinning: number;
  fogDensity: number;
  edgeBudget: number;
  minEdgeWeight: number;
  breathingEnabled: boolean;
  showSynapticPulses: boolean;
  visualTheme: VisualThemeId;
  colorPalette: ColorPaletteMode;
  hubHierarchy: number;
  synapticPulse: number;
  holoRings: number;
  depthAttenuation: number;
  bloom: number;
  ambientVoid: number;
  bloomThreshold: number;
  toneMapper: ToneMapperId;
  galaxiaEstelar: boolean;
  // Lentes y foco
  lensMode: LensMode;
  focusMode: FocusMode;
  focusHops: 1 | 2;
  syncActiveNote: boolean;
  hideSources: boolean;
  // Motor topológico v5
  ka: number;
  kr: number;
  gamma1: number;
  thetaCold: number;
  ktax: number;
  smallClusterRadialScale: number;
  smallClusterCohesion: number;
  workerTimeoutMs: number;
}

export const DEFAULT_CONNECTOME_SETTINGS: ConnectomePluginSettings = {
  sphereStyle: 1,
  nodeSizeScale: 1.0,
  hubScale: 1.0,
  showLabels: true,
  lodDebug: false,
  restBrightness: 0.38,
  colorSaturation: 1.18,
  opacity: 0.88,
  useAdditiveBlending: true,
  edgeCurvature: 1.05,
  edgeBundling: 0.68,
  leafOrbit: 0.80,
  edgeThinning: 0.70,
  fogDensity: 0.42,
  edgeBudget: 0.90,
  minEdgeWeight: 0.28,
  breathingEnabled: true,
  showSynapticPulses: true,
  visualTheme: 'cosmic',
  colorPalette: 'cosmic',
  hubHierarchy: 0.60,
  synapticPulse: 0.45,
  holoRings: 0.50,
  depthAttenuation: 0.45,
  bloom: 0.40,
  ambientVoid: 0.38,
  bloomThreshold: 0.85,
  toneMapper: 'peak',
  galaxiaEstelar: false,
  lensMode: 'topics',
  focusMode: 'global',
  focusHops: 1,
  syncActiveNote: true,
  hideSources: false,
  ka: 0.60,
  kr: 30.0,
  gamma1: 1.25,
  thetaCold: 0.80,
  ktax: 0.014,
  smallClusterRadialScale: 0.58,
  smallClusterCohesion: 1.55,
  workerTimeoutMs: 0,
};

export default class ConnectomeGraphPlugin extends Plugin {
  private pluginSettings: ConnectomePluginSettings = { ...DEFAULT_CONNECTOME_SETTINGS };

  public override async onload(): Promise<void> {
    await this.loadSettings();

    const cachePath = this.getBinaryCachePath();

    this.registerView(
      VIEW_TYPE_CONNECTOME,
      (leaf: WorkspaceLeaf) =>
        new ConnectomeGraphView(leaf, {
          cachePath,
          getSettings: () => this.pluginSettings,
          saveSettings: async (patch) => {
            this.pluginSettings = { ...this.pluginSettings, ...patch };
            await this.saveData(this.pluginSettings);
          },
        }),
    );

    this.addRibbonIcon('git-fork', 'Abrir Grafo Conectoma 3D', () => {
      void this.activateView();
    });

    this.addCommand({
      id: 'open-connectome-3d-graph',
      name: 'Abrir Grafo Conectoma 3D',
      callback: () => {
        void this.activateView();
      },
    });
  }

  public override onunload(): void {
    // Obsidian gestiona el cierre de vistas registradas sin forzar detach del workspace.
  }

  private getBinaryCachePath(): string {
    const pluginDir =
      this.manifest.dir ??
      `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
    return `${pluginDir}/layout-cache.bin`;
  }

  private async activateView(): Promise<void> {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE_CONNECTOME)[0];

    if (!leaf) {
      leaf = workspace.getLeaf('tab');
      await leaf.setViewState({
        type: VIEW_TYPE_CONNECTOME,
        active: true,
      });
    }

    await workspace.revealLeaf(leaf);
  }

  private async loadSettings(): Promise<void> {
    const raw = (await this.loadData()) as Partial<ConnectomePluginSettings> | null;
    this.pluginSettings = { ...DEFAULT_CONNECTOME_SETTINGS, ...raw };
  }
}
