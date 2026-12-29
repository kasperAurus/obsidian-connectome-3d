import * as esbuild from 'esbuild';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outfile = path.join(root, 'tests/.tmp/graph.test.mjs');
fs.mkdirSync(path.dirname(outfile), { recursive: true });

await esbuild.build({
  entryPoints: [path.join(root, 'tests/ts/graph.test.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile,
  alias: {
    '@core-graph': path.join(root, 'packages/core-graph/src/index.ts'),
  },
  external: ['obsidian'],
  logLevel: 'error',
});

const result = spawnSync(process.execPath, ['--test', outfile], { stdio: 'inherit' });
process.exit(result.status ?? 1);
