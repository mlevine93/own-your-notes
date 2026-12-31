// Builds the in-browser preview: the real web app plus the real store and routes on SQLite (WebAssembly).
// The real Notion importer comes too, with small browser stand-ins for the server-only modules it uses.
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

const at = (p: string) => path.resolve('src/demo', p);
const browserFiles: Plugin = {
  name: 'oyn-browser-files',
  enforce: 'pre',
  resolveId: (id, from) =>
    id === '../files.js' && from?.endsWith('/server/import/notion.ts') ? at('import/files.ts')
    : id === './transcribe' && from?.endsWith('/web/recording.tsx') ? at('no-transcribe.ts')
    : undefined,
};

export default defineConfig({
  root: 'src/demo',
  base: './',
  plugins: [browserFiles, react()],
  define: { __OYN_DEMO__: 'true' },
  resolve: {
    alias: [
      { find: 'node:events', replacement: at('events.ts') },
      { find: 'node:fs', replacement: at('import/fs.ts') },
      { find: 'node:path', replacement: at('import/path.ts') },
      { find: 'node:crypto', replacement: at('import/shims.ts') },
      { find: 'jsdom', replacement: at('import/shims.ts') },
      { find: /^@blocknote\/server-util(\/dom)?$/, replacement: at('import/shims.ts') },
    ],
  },
  optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm'] },
  build: { outDir: '../../dist/demo', emptyOutDir: true, chunkSizeWarningLimit: 8000 },
});
