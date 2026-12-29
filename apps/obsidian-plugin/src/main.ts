import type {
  ColorPaletteMode,
  EdgeRelationTypeValue,
  FocusMode,
  LensMode,
  NoteClassType,
  SphereStyle,
  TagNodeMode,
} from '@core-graph';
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
  edgeWidth: number;
  edgeHierarchy: number;
  edgeColorVar: number;
  hdrCoreSoften: number;
  colorPalette: ColorPaletteMode;
  coreGradient: number;
  fogDensity: number;
  edgeBudget: number;
  minEdgeWeight: number;
  breathingEnabled: boolean;
  showSynapticPulses: boolean;
  // Lentes y foco
  lensMode: LensMode;
  focusMode: FocusMode;
  focusHops: 1 | 2;
  syncActiveNote: boolean;
  hideSources: boolean;
  tagNodeMode: TagNodeMode;
  tagEdgeWeight: number;
  hiddenClasses: NoteClassType[];
  relationFilter: EdgeRelationTypeValue | 'all';
  // Motor topológico v5
  ka: number;
  kr: number;
  gamma1: number;
  thetaCold: number;
  ktax: number;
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
  edgeWidth: 0.72,
  edgeHierarchy: 0.72,
  edgeColorVar: 0.55,
  hdrCoreSoften: 1.05,
  colorPalette: 'cosmic',
  coreGradient: 0.78,
  fogDensity: 0.42,
  edgeBudget: 0.90,
  minEdgeWeight: 0.28,
  breathingEnabled: true,
  showSynapticPulses: true,
  lensMode: 'topics',
  focusMode: 'global',
  focusHops: 1,
  syncActiveNote: true,
  hideSources: false,
  tagNodeMode: 'classic',
  tagEdgeWeight: 0.65,
  hiddenClasses: [],
  relationFilter: 'all',
  ka: 0.62,
  kr: 28.0,
  gamma1: 1.05,
  thetaCold: 0.80,
  ktax: 0.008,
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
