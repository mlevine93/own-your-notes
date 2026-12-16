// Builds the in-browser preview: the real web app plus the real store and routes on SQLite (WebAssembly).
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  root: 'src/demo',
  base: './',
  plugins: [react()],
  define: { __OYN_DEMO__: 'true' },
  resolve: { alias: { 'node:events': path.resolve('src/demo/events.ts') } },
  optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm'] },
  build: { outDir: '../../dist/demo', emptyOutDir: true, chunkSizeWarningLimit: 8000 },
});
