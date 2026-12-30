/**
 * Referencias CPU del AA analítico de cintas y del fallback de perpendicular.
 * El fragment/vertex shader replica estas fórmulas.
 */

export function ribbonCoreMask(distPx: number, halfCorePx: number, fwPx: number): number {
  const fw = Math.max(0.45, fwPx);
  const inner = Math.max(0, halfCorePx - 0.5 * fw);
  const outer = halfCorePx + 0.5 * fw;
  const t = Math.max(0, Math.min(1, (distPx - inner) / Math.max(1e-8, outer - inner)));
  const s = t * t * (3 - 2 * t);
  return 1 - s;
}

/** Conserva energía cuando el AA ensancha fibras de ~1 px. */
export function ribbonEnergyCompensation(halfCorePx: number, fwPx: number): number {
  const core = Math.max(0.35, halfCorePx);
  const fw = Math.max(0.45, fwPx);
  return Math.min(1, core / (core + 0.35 * fw));
}

export function stableRibbonPerp(
  screenDirX: number,
  screenDirY: number,
  chordDirX: number,
  chordDirY: number,
): [number, number] {
  const sLen = Math.hypot(screenDirX, screenDirY);
  if (sLen > 1e-4) {
    return [-screenDirY / sLen, screenDirX / sLen];
  }
  const cLen = Math.hypot(chordDirX, chordDirY);
  if (cLen > 1e-4) {
    return [-chordDirY / cLen, chordDirX / cLen];
  }
  return [1, 0];
}
