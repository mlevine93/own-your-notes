// Shared helpers for the release QA checks (see qa/README.md). Each check starts its own server
// from dist/ on its own port with a throwaway data folder, and reports PASS / FAIL lines.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(ROOT, 'package.json'));
export const playwright = () => require('playwright');
export const Database = () => require('better-sqlite3');
/** Chrome for the browser checks: CHROME_PATH, then the usual places, then Playwright's own. */
export function chromeOptions() {
  const tries = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/opt/pw-browsers/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
  const found = tries.find((p) => p && fs.existsSync(p) && fs.statSync(p).isFile());
  return found ? { executablePath: found } : {};
}

let nextPort = Number(process.env.QA_PORT) || 4300;
export const port = () => nextPort++;
export const tmpDir = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `oyn-qa-${name}-`));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Start the built server. `ready` resolves once /api/health answers. */
export function server(DATA, PORT, extraEnv = {}) {
  let log = '';
  const p = spawn('node', [path.join(ROOT, 'dist/server.js')], {
    env: { ...process.env, OYN_DATA_DIR: DATA, PORT: String(PORT), OYN_WEB_DIR: path.join(ROOT, 'dist/web'), ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  p.stdout.on('data', (d) => (log += d));
  p.stderr.on('data', (d) => (log += d));
  p.log = () => log;
  p.exitCode_ = null;
  p.exited = new Promise((r) => p.on('exit', (c) => { p.exitCode_ = c; r(c); }));
  p.ready = (async () => {
    for (let i = 0; i < 1200; i++) {
      if (p.exitCode_ !== null) throw new Error('server exited: ' + log.slice(-800));
      try { if ((await fetch(`http://127.0.0.1:${PORT}/api/health`)).ok) return; } catch {}
      await sleep(50);
    }
    throw new Error('server did not start: ' + log.slice(-800));
  })();
  p.stop = async (signal = 'SIGTERM') => { if (p.exitCode_ === null) { p.kill(signal); await p.exited; } };
  return p;
}

/** JSON API client: api(PORT)('POST', '/api/pages', body) -> { s: status, b: parsed body } */
export const api = (PORT) => (m, u, b) =>
  fetch(`http://127.0.0.1:${PORT}` + u, { method: m, headers: { 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined })
    .then(async (r) => ({ s: r.status, b: await r.json().catch(() => null) }));
export const para = (t) => ({ type: 'paragraph', content: [{ type: 'text', text: t, styles: {} }] });
export const editor = (page) => page.locator('.doc .bn-editor').first();
export const pageText = async (A, id) => JSON.stringify((await A('GET', `/api/pages/${id}?fresh=1`)).b?.content ?? '');

/** Collects results. ok(name, passed, detail). finish() prints them and sets the exit code. */
export function report(check) {
  const rows = [];
  return {
    ok(name, passed, detail = '') { rows.push({ name, passed: passed === true ? 'PASS' : passed === 'skip' ? 'SKIP' : 'FAIL', detail: String(detail) }); },
    measure(name, value, limit, unit = 'ms') { rows.push({ name: `${name} (limit ${limit}${unit})`, passed: value <= limit ? 'PASS' : 'FAIL', detail: `${Math.round(value)}${unit}` }); },
    finish() {
      for (const r of rows) console.log(`${r.passed}\t${check}\t${r.name}${r.detail ? '\t' + r.detail : ''}`);
      if (rows.some((r) => r.passed === 'FAIL')) process.exitCode = 1;
    },
  };
}
