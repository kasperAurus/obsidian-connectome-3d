import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  normalizeWheelDelta,
  panWorldPerPixel,
  worldPointOnTargetPlane,
} from '../../packages/core-graph/src/index.ts';

describe('Zoom anclado al cursor y normalización de rueda', () => {
  it('normaliza deltaMode 0/1/2 a píxeles CSS consistentes', () => {
    assert.equal(normalizeWheelDelta(12, 0, 800), 12);
    assert.equal(normalizeWheelDelta(3, 1, 800), 48);
    assert.equal(normalizeWheelDelta(1, 2, 720), 720);
    assert.equal(normalizeWheelDelta(-2, 2, 640), -1280);
  });

  it('el factor de paneo sigue 2 * R * tan(fov/2) / height y no usa el suelo 0.08', () => {
    const factor = panWorldPerPixel(260, 52, 800);
    const expected = (2 * 260 * Math.tan((52 * Math.PI) / 360)) / 800;
    assert.ok(Math.abs(factor - expected) < 1e-12);
    const tiny = panWorldPerPixel(4, 52, 800);
    assert.ok(tiny < 0.08, `paneo a radio pequeño (${tiny}) no debe quedar clavado en 0.08`);
  });

  it('un punto fuera de centro permanece anclado tras un paso de zoom', () => {
    const eye = [0, 0, 260] as const;
    const target = [0, 0, 0] as const;
    const forward = [0, 0, -1] as const;
    const right = [1, 0, 0] as const;
    const up = [0, 1, 0] as const;
    const viewW = 1280;
    const viewH = 800;
    const localX = 980;
    const localY = 220;
    const point = new Float32Array(3);
    const ok = worldPointOnTargetPlane(
      eye[0], eye[1], eye[2],
      target[0], target[1], target[2],
      forward[0], forward[1], forward[2],
      right[0], right[1], right[2],
      up[0], up[1], up[2],
      52, viewW, viewH, localX, localY, point,
    );
    assert.equal(ok, true);
    assert.ok(Math.hypot(point[0]!, point[1]!) > 8, 'el ancla debe quedar fuera del centro');

    const scale = 0.82;
    const nextTarget = [
      target[0] + (point[0]! - target[0]) * (1 - scale),
      target[1] + (point[1]! - target[1]) * (1 - scale),
      target[2] + (point[2]! - target[2]) * (1 - scale),
    ];
    const nextRadius = 260 * scale;
    const nextEye = [nextTarget[0]!, nextTarget[1]!, nextTarget[2]! + nextRadius] as const;
    const after = new Float32Array(3);
    const ok2 = worldPointOnTargetPlane(
      nextEye[0], nextEye[1], nextEye[2],
      nextTarget[0]!, nextTarget[1]!, nextTarget[2]!,
      0, 0, -1,
      1, 0, 0,
      0, 1, 0,
      52, viewW, viewH, localX, localY, after,
    );
    assert.equal(ok2, true);
    const drift = Math.hypot(after[0]! - point[0]!, after[1]! - point[1]!, after[2]! - point[2]!);
    assert.ok(drift < 1e-4, `el punto bajo el cursor derivó ${drift.toExponential(2)} tras el zoom`);

    const offsetBefore = Math.hypot(point[0]! - target[0], point[1]! - target[1], point[2]! - target[2]);
    const offsetAfter = Math.hypot(point[0]! - nextTarget[0]!, point[1]! - nextTarget[1]!, point[2]! - nextTarget[2]!);
    assert.ok(Math.abs(offsetAfter - offsetBefore * scale) < 1e-6);
  });
});
