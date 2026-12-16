// Streaming zip extraction (works for multi-GB Notion exports without loading them
// into memory). Unpacks the nested "Export-...-Part-N.zip" files Notion produces.
import yauzl from 'yauzl';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

export const LIMITS = { maxFiles: 500_000, maxBytes: 50 * 1024 ** 3 };

export async function extractZip(zipFile: string, destDir: string): Promise<number> {
  fs.mkdirSync(destDir, { recursive: true });
  const root = path.resolve(destDir);
  const zip = await new Promise<yauzl.ZipFile>((res, rej) =>
    yauzl.open(zipFile, { lazyEntries: true, autoClose: true, decodeStrings: true }, (e, z) => (e ? rej(e) : res(z!))),
  );
  let count = 0;
  let bytes = 0;
  await new Promise<void>((resolve, reject) => {
    zip.on('error', reject);
    zip.on('end', resolve);
    zip.on('entry', async (entry: yauzl.Entry) => {
      try {
        const name = entry.fileName.replace(/\\/g, '/');
        const target = path.resolve(root, name);
        if (target !== root && !target.startsWith(root + path.sep)) throw new Error(`Unsafe path in zip: ${name}`);
        if (++count > LIMITS.maxFiles) throw new Error('Zip has too many files');
        bytes += entry.uncompressedSize;
        if (bytes > LIMITS.maxBytes) throw new Error('Zip is too large');
        if (name.endsWith('/')) {
          fs.mkdirSync(target, { recursive: true });
        } else {
          fs.mkdirSync(path.dirname(target), { recursive: true });
          const rs = await new Promise<NodeJS.ReadableStream>((res, rej) => zip.openReadStream(entry, (e, s) => (e ? rej(e) : res(s!))));
          await pipeline(rs, fs.createWriteStream(target));
        }
        zip.readEntry();
      } catch (e) {
        zip.close();
        reject(e);
      }
    });
    zip.readEntry();
  });
  return count;
}

/** Extract a Notion export, including zips nested inside it. Returns the folder. */
export async function extractNotionExport(zipFile: string, destDir: string): Promise<string> {
  await extractZip(zipFile, destDir);
  // Notion wraps big exports as zip-in-zip. Unpack any .zip whose folder holds nothing but zips.
  for (let depth = 0; depth < 3; depth++) {
    const entries = fs.readdirSync(destDir, { withFileTypes: true });
    const zips = entries.filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.zip'));
    const others = entries.filter((e) => !(e.isFile() && e.name.toLowerCase().endsWith('.zip')));
    if (!zips.length || others.some((e) => e.isFile() && !e.name.startsWith('.'))) break;
    for (const z of zips) {
      const zp = path.join(destDir, z.name);
      await extractZip(zp, destDir);
      fs.unlinkSync(zp);
    }
  }
  return destDir;
}
