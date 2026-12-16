// Builds the public website into dist/site: the static pages in site/ plus the in-browser demo at /try/.
// Any static host can serve dist/site. On Vercel (vercel.json) the waitlist function is api/waitlist.js.
import { execSync } from 'node:child_process';
import fs from 'node:fs';

const out = 'dist/site';
fs.rmSync(out, { recursive: true, force: true });
fs.cpSync('site', out, { recursive: true, filter: (f) => !f.endsWith('README.md') });
execSync('npx vite build -c vite.demo.config.ts --logLevel warn', { stdio: 'inherit' });
fs.cpSync('dist/demo', `${out}/try`, { recursive: true });
console.log(`built ${out} (site + /try/ demo)`);
