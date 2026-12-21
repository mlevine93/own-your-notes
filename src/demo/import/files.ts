// Files for the browser build (stands in for src/server/files.ts): remembers which zip entry each file came
// from, then copies them into IndexedDB one at a time so a big export never sits in memory.
import type { Entry } from '../../shared/unzip-web';
import { keepFile } from '../idb';

const MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif', heic: 'image/heic',
  pdf: 'application/pdf', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', txt: 'text/plain', csv: 'text/csv',
};

export class Files {
  private waiting: { id: string; name: string; entry: Entry }[] = [];

  put(entry: Entry, name: string) {
    const id = crypto.randomUUID();
    this.waiting.push({ id, name, entry });
    return { id, name };
  }

  /** Copy every file into this browser. Returns the names of those that didn't fit or couldn't be read. */
  async keepAll(progress?: (done: number, total: number) => unknown): Promise<string[]> {
    const failed: string[] = [];
    for (const [i, f] of this.waiting.entries()) {
      try {
        const b = await f.entry.blob();
        await keepFile(f.id, { name: f.name, blob: b.slice(0, b.size, MIME[f.name.split('.').pop()!.toLowerCase()] ?? 'application/octet-stream') });
      } catch {
        failed.push(f.name);
      }
      await progress?.(i + 1, this.waiting.length);
    }
    return failed;
  }

  static url(f: { id: string; name: string }) {
    return `/files/${f.id}/${encodeURIComponent(f.name)}`;
  }
}
