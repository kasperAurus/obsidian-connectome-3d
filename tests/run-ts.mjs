import * as esbuild from 'esbuild';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'tests/.tmp');
fs.mkdirSync(outDir, { recursive: true });

const entries = [
  { src: 'tests/ts/graph.test.ts', out: 'graph.test.mjs' },
  { src: 'tests/ts/phase2.test.ts', out: 'phase2.test.mjs' },
  { src: 'tests/ts/labels-private-indice.test.ts', out: 'labels-private-indice.test.mjs' },
  { src: 'tests/ts/phase3a.test.ts', out: 'phase3a.test.mjs' },
  { src: 'tests/ts/phase3b.test.ts', out: 'phase3b.test.mjs' },
  { src: 'tests/ts/slider-smoothness.test.ts', out: 'slider-smoothness.test.mjs' },
  { src: 'tests/ts/phase3c.test.ts', out: 'phase3c.test.mjs' },
  { src: 'tests/ts/phase4a-color-reltype.test.ts', out: 'phase4a-color-reltype.test.mjs' },
  { src: 'tests/ts/orbital-isotropy.test.ts', out: 'orbital-isotropy.test.mjs' },
  { src: 'tests/ts/camera-zoom.test.ts', out: 'camera-zoom.test.mjs' },
  { src: 'tests/ts/picking-shader.test.ts', out: 'picking-shader.test.mjs' },
  { src: 'tests/ts/phase4b-bundles-small-clusters.test.ts', out: 'phase4b-bundles-small-clusters.test.mjs' },
  { src: 'tests/ts/phase4c-typography-ambient-camera.test.ts', out: 'phase4c-typography-ambient-camera.test.mjs' },
];

for (const entry of entries) {
  await esbuild.build({
    entryPoints: [path.join(root, entry.src)],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: path.join(outDir, entry.out),
    alias: {
      '@core-graph': path.join(root, 'packages/core-graph/src/index.ts'),
    },
    external: ['obsidian'],
    logLevel: 'error',
  });
}

const result = spawnSync(
  process.execPath,
  ['--test', path.join(outDir, 'graph.test.mjs'), path.join(outDir, 'phase2.test.mjs'), path.join(outDir, 'labels-private-indice.test.mjs'), path.join(outDir, 'phase3a.test.mjs'), path.join(outDir, 'phase3b.test.mjs'), path.join(outDir, 'slider-smoothness.test.mjs'), path.join(outDir, 'phase3c.test.mjs'), path.join(outDir, 'phase4a-color-reltype.test.mjs'), path.join(outDir, 'orbital-isotropy.test.mjs'), path.join(outDir, 'camera-zoom.test.mjs'), path.join(outDir, 'picking-shader.test.mjs'), path.join(outDir, 'phase4b-bundles-small-clusters.test.mjs'), path.join(outDir, 'phase4c-typography-ambient-camera.test.mjs')],
  { stdio: 'inherit' },
);
process.exit(result.status ?? 1);
