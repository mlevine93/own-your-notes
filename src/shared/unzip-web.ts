// Reads a .zip in the browser without loading it into memory: only the file list is read up front, and
// each file is sliced out of the Blob and unpacked when asked for: small ones by fflate (starting the browser's
// DecompressionStream for each of thousands of pages is slow), big ones streamed by the browser itself.
// Handles Notion's zip-in-zip exports, several part files at once, and zips over 4 GB (zip64).

import { inflateSync } from 'fflate';

export type Entry = {
  /** Path inside the export, forward slashes, no leading slash and no ".." */
  path: string;
  /** Unpacked size in bytes */
  size: number;
  blob(): Promise<Blob>;
  text(): Promise<string>;
};

const WINDOW = 4 * 1024 * 1024;

export class ZipError extends Error {}

const bytes = async (b: Blob, from: number, to: number) => new DataView(await b.slice(from, to).arrayBuffer());

/** "a/./b\\c" -> "a/b/c". Anything that climbs out of the folder is clamped to it. */
export function cleanPath(p: string): string {
  const out: string[] = [];
  for (const s of p.replace(/\\/g, '/').split('/')) {
    if (!s || s === '.') continue;
    if (s === '..') out.pop();
    else out.push(s);
  }
  return out.join('/');
}

function decodeName(raw: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(raw);
  } catch {
    return new TextDecoder('windows-1252').decode(raw);
  }
}

async function inflate(b: Blob): Promise<Blob> {
  if (typeof DecompressionStream === 'undefined') throw new ZipError('This browser is too old to open zip files. Update it, or try another browser.');
  return new Response(b.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
}

/** The files of one zip, not looking inside zips it holds. */
export async function readZip(zip: Blob): Promise<Entry[]> {
  // The end record is in the last 22 bytes, or earlier when the zip has a comment (up to 64 KB).
  const tailAt = Math.max(0, zip.size - 65_557);
  const tail = await bytes(zip, tailAt, zip.size);
  let e = tail.byteLength - 22;
  while (e >= 0 && tail.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new ZipError("That doesn't look like a complete .zip file. If the download stopped early, download it again.");
  let count = tail.getUint16(e + 10, true);
  let dirSize = tail.getUint32(e + 12, true);
  let dirAt = tail.getUint32(e + 16, true);
  if ((count === 0xffff || dirSize === 0xffffffff || dirAt === 0xffffffff) && e >= 20 && tail.getUint32(e - 20, true) === 0x07064b50) {
    const at = Number(tail.getBigUint64(e - 20 + 8, true));
    const z = await bytes(zip, at, at + 56);
    if (z.byteLength < 56 || z.getUint32(0, true) !== 0x06064b50) throw new ZipError('That .zip file is damaged. Download it again.');
    count = Number(z.getBigUint64(32, true));
    dirSize = Number(z.getBigUint64(40, true));
    dirAt = Number(z.getBigUint64(48, true));
  }
  if (dirAt + dirSize > zip.size) throw new ZipError('That .zip file is cut short. Download it again.');
  const dir = await bytes(zip, dirAt, dirAt + dirSize);
  const out: Entry[] = [];
  // Thousands of small pages sit next to each other: read a few MB at a time, not each one on its own.
  let win: { from: number; to: number; buf: Promise<ArrayBuffer> } | null = null;
  const near = async (from: number, to: number) => {
    if (!win || from < win.from || to > win.to) {
      const end = Math.min(zip.size, Math.max(to, from + WINDOW));
      win = { from, to: end, buf: zip.slice(from, end).arrayBuffer() };
    }
    const w = win;
    const buf = await w.buf;
    return new Uint8Array(buf, Math.min(from - w.from, buf.byteLength), Math.max(0, Math.min(to, w.to) - from));
  };
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > dir.byteLength || dir.getUint32(p, true) !== 0x02014b50) throw new ZipError('That .zip file is damaged. Download it again.');
    const flags = dir.getUint16(p + 8, true);
    const method = dir.getUint16(p + 10, true);
    let packed = dir.getUint32(p + 20, true);
    let size = dir.getUint32(p + 24, true);
    const nameLen = dir.getUint16(p + 28, true);
    const extraLen = dir.getUint16(p + 30, true);
    const commentLen = dir.getUint16(p + 32, true);
    let at = dir.getUint32(p + 42, true);
    const name = decodeName(new Uint8Array(dir.buffer, dir.byteOffset + p + 46, nameLen));
    // zip64 sizes live in extra field 1, only the ones that didn't fit, in this order.
    for (let x = p + 46 + nameLen, end = x + extraLen; x + 4 <= end; ) {
      const id = dir.getUint16(x, true);
      const len = dir.getUint16(x + 2, true);
      if (id === 1) {
        let f = x + 4;
        const next = () => { const v = Number(dir.getBigUint64(f, true)); f += 8; return v; };
        if (size === 0xffffffff) size = next();
        if (packed === 0xffffffff) packed = next();
        if (at === 0xffffffff) at = next();
      }
      x += 4 + len;
    }
    p += 46 + nameLen + extraLen + commentLen;
    if (/[\\/]$/.test(name)) continue;
    const path = cleanPath(name);
    if (!path || path.startsWith('__MACOSX/') || /(^|\/)\.DS_Store$/.test(path)) continue;
    /** Small files come back as bytes, big ones as a Blob that was never in memory. */
    const read = async (): Promise<Uint8Array<ArrayBuffer> | Blob> => {
      if (flags & 1) throw new ZipError('That .zip file has a password on it. Notion exports never do.');
      const raw = await near(at, at + 30);
      const h = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
      if (h.byteLength < 30 || h.getUint32(0, true) !== 0x04034b50) throw new ZipError('That .zip file is damaged. Download it again.');
      const start = at + 30 + h.getUint16(26, true) + h.getUint16(28, true);
      const small = packed < WINDOW / 4 && size < WINDOW * 4;
      if (method === 0) return small ? near(start, start + packed) : zip.slice(start, start + packed);
      if (method !== 8) throw new ZipError("That .zip file was packed in a way browsers can't open.");
      if (!small) return inflate(zip.slice(start, start + packed));
      try {
        return inflateSync(await near(start, start + packed), { out: new Uint8Array(size) });
      } catch {
        throw new ZipError('That .zip file is damaged. Download it again.');
      }
    };
    out.push({
      path,
      size,
      blob: async () => { const d = await read(); return d instanceof Blob ? d : new Blob([d]); },
      text: async () => { const d = await read(); return d instanceof Blob ? d.text() : new TextDecoder().decode(d); },
    });
  }
  return out;
}

/** The text of each entry in turn, unpacking a few ahead of the one being used. */
export async function* texts(entries: Entry[], ahead = 16): AsyncGenerator<[Entry, string]> {
  const queue: Promise<string>[] = [];
  for (let i = 0; i < entries.length; i++) {
    while (queue.length < ahead && i + queue.length < entries.length) {
      const t = entries[i + queue.length].text();
      t.catch(() => undefined); // reported when its turn comes
      queue.push(t);
    }
    yield [entries[i], await queue.shift()!];
  }
}

const isZip = (e: Entry) => /\.zip$/i.test(e.path);
const isPart = (e: Entry) => /(^|\/)[^/]*Part-\d+\.zip$/i.test(e.path);

async function expand(zip: Blob, depth: number): Promise<Entry[]> {
  const entries = await readZip(zip);
  if (depth >= 3) return entries;
  // Notion wraps exports as zips inside a zip. A .zip next to other files is someone's attachment.
  const onlyZips = entries.length > 0 && entries.every(isZip);
  const out: Entry[] = [];
  for (const e of entries) {
    if (isZip(e) && (onlyZips || isPart(e))) out.push(...(await expand(await e.blob(), depth + 1)));
    else out.push(e);
  }
  return out;
}

/** Every file of a Notion export: one .zip, or several parts chosen together. The first copy of a path wins. */
export async function readExport(zips: Blob[]): Promise<Entry[]> {
  const seen = new Map<string, Entry>();
  for (const z of zips) for (const e of await expand(z, 0)) {
    const had = seen.get(e.path);
    if (!had) seen.set(e.path, e);
    else if (/(^|\/)index\.html$/.test(e.path)) {
      // Each part lists its own pages in an index.html at the same place. The importer needs all of them for page order.
      const text = async () => `${await had.text()}\n${await e.text()}`;
      seen.set(e.path, { path: e.path, size: had.size + e.size, text, blob: async () => new Blob([await text()]) });
    }
  }
  return [...seen.values()];
}
