import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { serviceWorker } from './src/web/sw-plugin';

export default defineConfig({
  root: 'src/web',
  plugins: [react(), serviceWorker()],
  define: { __OYN_DEMO__: 'false' },
  build: { outDir: '../../dist/web', emptyOutDir: true, chunkSizeWarningLimit: 4000 },
  server: { proxy: { '/api': 'http://127.0.0.1:3000', '/files': 'http://127.0.0.1:3000' } },
});
