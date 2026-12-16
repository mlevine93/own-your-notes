// The desktop app stops its server by closing the server's stdin (OYN_EXIT_WITH_STDIN=1).
// The stop must flush like SIGTERM does, and without the flag nothing changes for self-hosters.
import { describe, it, expect } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
  });

async function boot(env: Record<string, string>) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-stdin-'));
  const port = await freePort();
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
    env: { ...process.env, OYN_DATA_DIR: dataDir, PORT: String(port), OYN_HOST: '127.0.0.1', ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout!.on('data', (d) => (out += d));
  child.stderr!.on('data', (d) => (out += d));
  const deadline = Date.now() + 20000;
  while (!out.includes('is running at')) {
    if (Date.now() > deadline || child.exitCode !== null) throw new Error('server did not start: ' + out);
    await new Promise((r) => setTimeout(r, 50));
  }
  return { child, dataDir, base: `http://127.0.0.1:${port}` };
}
const exited = (c: ChildProcess, ms: number) =>
  new Promise<number | null>((resolve) => {
    if (c.exitCode !== null) return resolve(c.exitCode);
    const t = setTimeout(() => resolve(null), ms);
    c.on('exit', (code) => { clearTimeout(t); resolve(code); });
  });

describe('OYN_EXIT_WITH_STDIN', () => {
  it('closing stdin stops the server cleanly and flushes the Markdown mirror', async () => {
    const { child, dataDir, base } = await boot({ OYN_EXIT_WITH_STDIN: '1' });
    const res = await fetch(base + '/api/pages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Written just before quitting' }) });
    expect(res.ok).toBe(true);
    child.stdin!.end();
    expect(await exited(child, 15000)).toBe(0);
    // The mirror normally waits 1.5s; the stop flushed it before exiting.
    const md = fs.readdirSync(path.join(dataDir, 'markdown'), { recursive: true }).map(String);
    expect(md.some((f) => f.includes('Written just before quitting'))).toBe(true);
  }, 40000);

  it('without the flag, closing stdin does nothing (self-hosting unchanged)', async () => {
    const { child } = await boot({});
    child.stdin!.end();
    expect(await exited(child, 1500)).toBe(null);
    child.kill('SIGTERM');
    expect(await exited(child, 15000)).toBe(0);
  }, 40000);
});
