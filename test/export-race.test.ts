// A full export that is still downloading while a page is renamed must finish, not crash the server.
import { it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server/app';

it('export keeps streaming when the Markdown mirror renames a file mid-download', async () => {
  const made = createApp({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-export-race-')), mirrorDelayMs: 1 });
  try {
    const p = made.store.create({ title: 'Before', content: [] } as never);
    await made.mirror.sync();
    expect(fs.existsSync(path.join(made.mirror.dir, 'Before.md'))).toBe(true);
    const res = await made.app.request('/api/export');
    expect(res.status).toBe(200);
    made.store.save(p.id, { baseRev: made.store.row(p.id)!.head_rev, title: 'After' } as never);
    await made.mirror.sync();
    expect(fs.existsSync(path.join(made.mirror.dir, 'Before.md'))).toBe(false);
    const zip = Buffer.from(await res.arrayBuffer());
    expect(zip.includes(Buffer.from('Markdown/Before.md'))).toBe(true);
  } finally {
    await made.close();
  }
});
