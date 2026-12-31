import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { serviceWorker } from './src/web/sw-plugin';

// The speech-to-text library asks for the engine that includes graphics-card support, twice the size.
// We run it on the processor only, the one path that works (and is tested) in every browser.
const speechEngine = { find: 'onnxruntime-web/webgpu', replacement: 'onnxruntime-web/wasm' };

export default defineConfig({
  root: 'src/web',
  plugins: [react(), serviceWorker()],
  define: { __OYN_DEMO__: 'false' },
  resolve: { alias: [speechEngine] },
  worker: { format: 'es' },
  build: { outDir: '../../dist/web', emptyOutDir: true, chunkSizeWarningLimit: 4000 },
  server: { proxy: { '/api': 'http://127.0.0.1:3000', '/files': 'http://127.0.0.1:3000' } },
});
