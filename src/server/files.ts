// Attachments. Bytes live on disk under data/files/<sha256>, named by content,
// so the same image imported twice is stored once and a file is never overwritten.
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { DB } from './db.js';

const MIME: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.pdf': 'application/pdf', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.txt': 'text/plain', '.csv': 'text/csv',
  '.zip': 'application/zip', '.json': 'application/json', '.md': 'text/markdown',
};

export function mimeFor(name: string) {
  return MIME[path.extname(name).toLowerCase()] ?? 'application/octet-stream';
}

/** One "Range: bytes=…" part of a file. Null: send it all. 'bad': the part is outside the file. */
export function byteRange(header: string | undefined, size: number): { start: number; end: number } | 'bad' | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? '');
  if (!m || (!m[1] && !m[2])) return null; // no range, or several at once: the whole file is a valid answer
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return start >= size || start > end ? 'bad' : { start, end };
}

export type FileRow = { id: string; sha256: string; name: string; mime: string; size: number; page_id: string | null };

export class Files {
  dir: string;
  constructor(private db: DB, dataDir: string) {
    this.dir = path.join(dataDir, 'files');
    fs.mkdirSync(this.dir, { recursive: true });
  }

  put(bytes: Buffer, name: string, pageId: string | null, mime?: string): FileRow {
    const sha = createHash('sha256').update(bytes).digest('hex');
    const dest = path.join(this.dir, sha);
    if (!fs.existsSync(dest)) {
      const tmp = dest + '.' + randomUUID() + '.tmp';
      const fd = fs.openSync(tmp, 'w');
      fs.writeSync(fd, bytes);
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fs.renameSync(tmp, dest);
    }
    const row: FileRow = { id: randomUUID(), sha256: sha, name, mime: mime || mimeFor(name), size: bytes.length, page_id: pageId };
    this.db
      .prepare('INSERT INTO files (id, sha256, name, mime, size, page_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(row.id, row.sha256, row.name, row.mime, row.size, row.page_id, Date.now());
    return row;
  }

  get(id: string): (FileRow & { path: string }) | undefined {
    const r = this.db.prepare('SELECT * FROM files WHERE id = ?').get(id) as FileRow | undefined;
    return r ? { ...r, path: path.join(this.dir, r.sha256) } : undefined;
  }

  all(): (FileRow & { path: string })[] {
    return (this.db.prepare('SELECT * FROM files').all() as FileRow[]).map((r) => ({ ...r, path: path.join(this.dir, r.sha256) }));
  }

  /**
   * Deletes attachment bytes that no file record needs: not the live database and not any snapshot in
   * `snapshots` (restoring one must bring its images back). If a snapshot can't be read, nothing is deleted.
   * Returns how many files were removed.
   */
  sweep(snapshots: string[]): number {
    const keep = new Set((this.db.prepare('SELECT DISTINCT sha256 FROM files').all() as { sha256: string }[]).map((r) => r.sha256));
    for (const p of snapshots) {
      let snap: Database.Database | undefined;
      try {
        snap = new Database(p, { readonly: true, fileMustExist: true });
        const hasFiles = snap.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'files'`).get();
        if (hasFiles) for (const r of snap.prepare('SELECT DISTINCT sha256 FROM files').all() as { sha256: string }[]) keep.add(r.sha256);
      } catch {
        return 0;
      } finally {
        snap?.close();
      }
    }
    let removed = 0;
    for (const name of fs.readdirSync(this.dir)) {
      if (!/^[0-9a-f]{64}$/.test(name) || keep.has(name)) continue;
      fs.rmSync(path.join(this.dir, name), { force: true });
      removed++;
    }
    return removed;
  }

  static url(f: { id: string; name: string }) {
    return `/files/${f.id}/${encodeURIComponent(f.name)}`;
  }
}
