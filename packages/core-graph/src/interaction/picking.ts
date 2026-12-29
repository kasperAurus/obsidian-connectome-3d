import { projectWorldToScreen } from '../math/mat4';
import {
  NodeFlag,
  type GraphDataset,
  type GraphFilterState,
  type GraphThemeConfig,
} from '../types';
import { getDisplayPositions } from '../visual/galaxy';

const PROJ_SCRATCH = new Float32Array(4);

/**
 * Picking proyectado sincronizado con `nodeSizeScale` y `hubScale` (Zero-GC).
 * Devuelve el índice del nodo más cercano bajo `(localX, localY)` o `-1`.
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
  baseTolerancePx = 11,
): number {
  const { buffers, clusters } = dataset;
  const pos = getDisplayPositions(dataset);
  const rads = buffers.nodeRadii;
  const cIds = buffers.nodeClusterIds;
  const flags = buffers.nodeFlags;

  const globalSize = theme.nodeSizeScale ?? 1.0;
  const hubScale = theme.hubScale ?? 1.0;
  const enabledSet = filters.enabledClusterIds ? new Set(filters.enabledClusterIds) : null;

  let bestIdx = -1;
  let bestScore = Infinity;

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
    if (
      !projectWorldToScreen(
        viewProj,
        pos[i3]!,
        pos[i3 + 1]!,
        pos[i3 + 2]!,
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
    if (sx < -24 || sx > viewWidth + 24 || sy < -24 || sy > viewHeight + 24) continue;

    const isHub = (fl & NodeFlag.HUB) !== 0;
    const rWorld = rads[i]! * globalSize * (isHub ? hubScale : 1.0);
    const rPx = Math.max(
      baseTolerancePx,
      Math.min(38, (rWorld * viewHeight * 0.55) / Math.max(0.25, clipW) + 7),
    );

    const d = Math.hypot(sx - localX, sy - localY);
    if (d <= rPx) {
      const score = d + clipW * 0.015;
      if (score < bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
  }

  return bestIdx;
}
