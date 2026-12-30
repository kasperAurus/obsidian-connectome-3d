import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  InternalOrbitController,
  normalizeWheelDelta,
  panWorldPerPixel,
} from '../../packages/core-graph/src/index.ts';

function mockCanvas(): HTMLElement {
  const listeners = new Map<string, EventListener>();
  const el = {
    style: { cursor: 'grab' },
    hasAttribute: () => true,
    setAttribute: () => undefined,
    addEventListener: (type: string, fn: EventListener) => {
      listeners.set(type, fn);
    },
    removeEventListener: () => undefined,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 800, right: 1280, bottom: 800, x: 0, y: 0, toJSON: () => ({}) }),
    setPointerCapture: () => undefined,
  };
  return el as unknown as HTMLElement;
}

describe('Zoom centrado en el pivote y normalización de rueda', () => {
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

  it('el zoom de rueda y pinch conserva desiredTarget para orbitar el sistema como un conjunto', () => {
    const canvas = mockCanvas();
    const orbit = new InternalOrbitController({
      element: canvas,
      keyboardScope: canvas,
      initialRadius: 260,
    });
    orbit.snapTo(0, 0, 0, 260);
    const before = new Float32Array(3);
    orbit.copyDesiredTarget(before);
    assert.equal(before[0], 0);
    assert.equal(before[1], 0);
    assert.equal(before[2], 0);

    orbit.applyZoom(0.82);
    const afterWheel = new Float32Array(3);
    orbit.copyDesiredTarget(afterWheel);
    const driftWheel = Math.hypot(afterWheel[0]! - before[0]!, afterWheel[1]! - before[1]!, afterWheel[2]! - before[2]!);
    assert.ok(driftWheel < 1e-9, `el pivote derivó ${driftWheel} tras zoom de rueda`);
    assert.ok(orbit.getTargetRadius() < 260);

    orbit.applyZoom(1.18);
    const afterPinch = new Float32Array(3);
    orbit.copyDesiredTarget(afterPinch);
    const driftPinch = Math.hypot(afterPinch[0]! - before[0]!, afterPinch[1]! - before[1]!, afterPinch[2]! - before[2]!);
    assert.ok(driftPinch < 1e-9, `el pivote derivó ${driftPinch} tras zoom de pinch`);

    orbit.dispose();
  });
});
