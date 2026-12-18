// Vite plugin: builds sw.ts into dist/web/sw.js with this build's version and the list of files to save,
// so every new build is a new service worker and the browser offers the update.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import type { Plugin } from 'vite';
import { precacheList } from './swlogic';

export function serviceWorker(): Plugin {
  let publicDir = '';
  return {
    name: 'oyn-service-worker',
    apply: 'build',
    configResolved(c) {
      publicDir = c.publicDir;
    },
    async generateBundle(_opts, bundle) {
      const publicFiles = publicDir && fs.existsSync(publicDir) ? walk(publicDir).map((f) => path.relative(publicDir, f).split(path.sep).join('/')) : [];
      const files = [...Object.keys(bundle), ...publicFiles];
      const precache = precacheList(files);
      const hash = createHash('sha256');
      for (const name of Object.keys(bundle).sort()) hash.update(name);
      for (const f of publicFiles.sort()) hash.update(f).update(fs.readFileSync(path.join(publicDir, f)));
      const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'sw.ts');
      hash.update(fs.readFileSync(src)).update(fs.readFileSync(path.join(path.dirname(src), 'swlogic.ts')));
      const version = hash.digest('hex').slice(0, 12);
      const out = await build({
        entryPoints: [src],
        bundle: true,
        write: false,
        format: 'iife',
        target: 'es2020',
        minify: true,
        define: { __OYN_BUILD__: JSON.stringify({ version, precache }) },
      });
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: out.outputFiles[0].text });
    },
  };
}

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)]));
}
