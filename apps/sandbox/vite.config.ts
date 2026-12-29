import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const coreGraphSrc = path.resolve(__dirname, '../../packages/core-graph/src');

export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@core-graph\/(.+)$/,
        replacement: `${coreGraphSrc}/$1`,
      },
      {
        find: '@core-graph',
        replacement: path.join(coreGraphSrc, 'index.ts'),
      },
    ],
  },
  optimizeDeps: {
    exclude: ['@core-graph', '@connectome/core-graph'],
  },
  server: {
    host: true,
    port: 5173,
    strictPort: true,
    fs: {
      allow: [path.resolve(__dirname, '../..')],
    },
  },
  worker: {
    format: 'es',
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: true,
  },
});
