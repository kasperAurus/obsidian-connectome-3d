import { projectWorldToScreen } from '../math/mat4';
import {
  NodeFlag,
  type GraphDataset,
  type GraphFilterState,
  type GraphThemeConfig,
} from '../types';
import { getDisplayPositions } from '../visual/galaxy';
import { hubWeight } from '../visual/holo-rings';

const PROJ_SCRATCH = new Float32Array(4);

export const PICK_TOLERANCE_MOUSE_PX = 5;
export const PICK_TOLERANCE_TOUCH_PX = 11;
export const PICK_NEAR_CLIP_W = 0.15;
export const PICK_HUB_NEAR_Z = 0.25;

export interface PickNodeOptions {
  fovDeg?: number;
  sphereStyle?: number;
  hubHierarchy?: number;
  pointerKind?: 'mouse' | 'touch' | string;
  cameraPosition?: ArrayLike<number>;
}

function hubCentralityLocal(radius: number): number {
  return Math.max(0, Math.min(1, (radius - 0.52) / 1.10));
}

/**
 * Diámetro CSS del punto según `POINTS_VERTEX_SHADER`:
 * `clamp(rad * focusScale * styleBoost * viewportH * 0.92 / clip.w, minPx, 54)`.
 */
export function shaderPointDiameterPx(
  radiusWorld: number,
  flags: number,
  focus: number,
  theme: GraphThemeConfig,
  viewHeight: number,
  clipW: number,
): number {
  const isHub = (flags & NodeFlag.HUB) !== 0;
  const isBridge = (flags & NodeFlag.BRIDGE) !== 0;
  const globalSize = theme.nodeSizeScale ?? 1.0;
  const hubScale = theme.hubScale ?? 1.0;
  const hubHierarchy = theme.hubHierarchy ?? 0.60;
  const sphereStyle = (theme.sphereStyle ?? 1) as number;
  let rad = radiusWorld * globalSize * (isHub ? hubScale : 1.0);
  const hw = Math.max(hubCentralityLocal(radiusWorld), isHub ? 0.85 : 0, isBridge ? 0.55 : 0);
  rad *= 1.0 + 0.22 * hubHierarchy * hw;
  const focusScale = focus > 3.5 ? 1.48 : focus > 2.5 ? 1.38 : focus > 1.5 ? 1.15 : 1.0;
  const styleBoost = sphereStyle === 5 ? 1.38 : sphereStyle === 6 ? 1.28 : 1.0;
  const px = (rad * focusScale * styleBoost * viewHeight * 0.92) / Math.max(0.35, clipW);
  const minPx = sphereStyle === 5 || sphereStyle === 6 ? 2.8 : 1.6;
  return Math.max(minPx, Math.min(54.0, px));
}

/**
 * Radio CSS del quad de hub según `HUB_VERTEX_SHADER`, proyectado con FOV.
 */
export function shaderHubRadiusPx(
  radiusWorld: number,
  flags: number,
  focus: number,
  theme: GraphThemeConfig,
  viewHeight: number,
  viewDepth: number,
  fovDeg: number,
): number {
  const isHub = (flags & NodeFlag.HUB) !== 0;
  const isBridge = (flags & NodeFlag.BRIDGE) !== 0;
  const globalSize = theme.nodeSizeScale ?? 1.0;
  const hubScale = theme.hubScale ?? 1.0;
  const hubHierarchy = theme.hubHierarchy ?? 0.60;
  const sphereStyle = (theme.sphereStyle ?? 1) as number;
  const hw = hubWeight(radiusWorld, isHub, isBridge);
  const focusScale = focus > 3.5 ? 1.42 : focus > 2.5 ? 1.32 : focus > 1.5 ? 1.12 : 1.0;
  const styleScale = sphereStyle === 5 ? 1.28 : sphereStyle === 6 ? 1.85 : 1.0;
  let rad = radiusWorld * globalSize * hubScale * focusScale * styleScale;
  rad *= 1.0 + 0.22 * hubHierarchy * hw;
  const fov = Number.isFinite(fovDeg) && fovDeg > 1 ? fovDeg : 52;
  const tanV = Math.tan((fov * Math.PI) / 360);
  return (rad * (viewHeight * 0.5)) / Math.max(1e-4, tanV * Math.max(0.25, viewDepth));
}

function usesInstancedHubPass(flags: number, sphereStyle: number): boolean {
  if ((flags & NodeFlag.HUB) === 0) return false;
  return sphereStyle === 0 || sphereStyle === 3 || sphereStyle === 4 || sphereStyle === 5 || sphereStyle === 6;
}

/**
 * Picking proyectado alineado con el tamaño CSS de los shaders de nodo/hub.
 * Si el puntero cae dentro de uno o más núcleos visibles, gana el de menor profundidad;
 * si no, el nodo visible más cercano en pantalla dentro de la tolerancia (~5 px ratón, ~11 px táctil).
 */
export function pickNodeAtScreen(
  dataset: GraphDataset,
  viewProj: Float32Array,
  viewWidth: number,
  viewHeight: number,
  localX: number,
  localY: number,
  theme: GraphThemeConfig,
  filters: GraphFilterState,
  baseTolerancePx?: number,
  options?: PickNodeOptions,
): number {
  const { buffers, clusters } = dataset;
  const pos = getDisplayPositions(dataset);
  const rads = buffers.nodeRadii;
  const cIds = buffers.nodeClusterIds;
  const flags = buffers.nodeFlags;
  const focusState = buffers.nodeFocusState;
  const sphereStyle = (options?.sphereStyle ?? theme.sphereStyle ?? 1) as number;
  const fovDeg = options?.fovDeg ?? 52;
  const pointerKind = options?.pointerKind ?? 'mouse';
  const tolerance =
    baseTolerancePx ??
    (pointerKind === 'touch' ? PICK_TOLERANCE_TOUCH_PX : PICK_TOLERANCE_MOUSE_PX);
  const enabledSet = filters.enabledClusterIds ? new Set(filters.enabledClusterIds) : null;
  const cam = options?.cameraPosition;

  let coreIdx = -1;
  let coreDepth = Infinity;
  let nearIdx = -1;
  let nearDist = Infinity;
  let nearDepth = Infinity;

  for (let i = 0; i < buffers.nodeCount; i++) {
    const fl = flags[i]!;
    if ((fl & NodeFlag.HIDDEN) !== 0) continue;

    const cid = cIds[i]!;
    const cluster = clusters[cid];
    if (cluster) {
      if (cluster.enabled === false) continue;
      if (enabledSet !== null && !enabledSet.has(cluster.id)) continue;
    }

    const i3 = i * 3;
    const wx = pos[i3]!;
    const wy = pos[i3 + 1]!;
    const wz = pos[i3 + 2]!;
    if (
      !projectWorldToScreen(
        viewProj,
        wx,
        wy,
        wz,
        viewWidth,
        viewHeight,
        PROJ_SCRATCH,
      )
    ) {
      continue;
    }

    const sx = PROJ_SCRATCH[0]!;
    const sy = PROJ_SCRATCH[1]!;
    const clipW = PROJ_SCRATCH[2]!;
    if (clipW <= PICK_NEAR_CLIP_W) continue;
    if (sx < -64 || sx > viewWidth + 64 || sy < -64 || sy > viewHeight + 64) continue;

    const foc = focusState[i] ?? 1.0;
    if (cluster && cluster.enabled === false && foc < 1.5) continue;

    let viewDepth = clipW;
    if (cam && cam.length >= 3) {
      viewDepth = Math.hypot(wx - cam[0]!, wy - cam[1]!, wz - cam[2]!);
    }
    const instancedHub = usesInstancedHubPass(fl, sphereStyle);
    if (instancedHub && viewDepth <= PICK_HUB_NEAR_Z) continue;

    const coreR = instancedHub
      ? shaderHubRadiusPx(rads[i]!, fl, foc, theme, viewHeight, viewDepth, fovDeg)
      : shaderPointDiameterPx(rads[i]!, fl, foc, theme, viewHeight, clipW) * 0.5;

    const d = Math.hypot(sx - localX, sy - localY);
    if (d <= coreR) {
      if (clipW < coreDepth) {
        coreDepth = clipW;
        coreIdx = i;
      }
    } else if (d <= coreR + tolerance) {
      if (d < nearDist - 1e-6 || (Math.abs(d - nearDist) <= 1e-6 && clipW < nearDepth)) {
        nearDist = d;
        nearDepth = clipW;
        nearIdx = i;
      }
    }
  }

  return coreIdx >= 0 ? coreIdx : nearIdx;
}
