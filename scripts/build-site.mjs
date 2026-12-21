// Builds the public website into dist/site: the static pages in site/, the Notion Checkup's script,
// and the in-browser demo at /try/.
// Any static host can serve dist/site. On Vercel (vercel.json) the waitlist function is api/waitlist.js.
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import { build } from 'esbuild';

const out = 'dist/site';
fs.rmSync(out, { recursive: true, force: true });
fs.cpSync('site', out, { recursive: true, filter: (f) => !f.endsWith('README.md') });
execSync('npx vite build -c vite.demo.config.ts --logLevel warn', { stdio: 'inherit' });
fs.cpSync('dist/demo', `${out}/try`, { recursive: true });
await build({ entryPoints: ['src/checkup/page.ts'], bundle: true, minify: true, format: 'esm', target: 'es2022', outfile: `${out}/checkup.js` });
console.log(`built ${out} (site + /try/ demo)`);
