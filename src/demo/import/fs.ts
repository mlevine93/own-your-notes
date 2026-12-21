// The few node:fs calls the Notion importer makes, answered from an export held in memory (browser build only).
// Text files are unpacked before the import starts; pictures and other files stay in the zip until they're kept.
import { texts as unpack, type Entry } from '../../shared/unzip-web';

const ROOT = '/export';
let texts = new Map<string, string>();
let others = new Map<string, Entry>();
let dirs = new Map<string, Map<string, boolean>>(); // folder -> name -> is it a folder

export async function mount(entries: Entry[], progress?: (done: number) => unknown): Promise<string> {
  texts = new Map();
  others = new Map();
  dirs = new Map([[ROOT, new Map()]]);
  const total = entries.reduce((s, e) => s + (isText(e.path) ? e.size : 0), 0) || 1;
  let done = 0;
  for await (const [e, text] of unpack(entries.filter((x) => isText(x.path)))) {
    let t = text;
    // Every HTML page carries the same few KB of styles, which the importer doesn't read.
    if (/\.html$/i.test(e.path)) t = t.replace(/<style>[\s\S]*?<\/style>/, '');
    texts.set(`${ROOT}/${e.path}`, t);
    done += e.size;
    await progress?.(done / total);
  }
  for (const e of entries) {
    const abs = `${ROOT}/${e.path}`;
    if (!isText(e.path)) others.set(abs, e);
    const parts = abs.split('/');
    for (let i = 2; i < parts.length; i++) {
      const dir = parts.slice(0, i).join('/');
      if (!dirs.has(dir)) dirs.set(dir, new Map());
      dirs.get(dir)!.set(parts[i], i < parts.length - 1 || !!dirs.get(dir)!.get(parts[i]));
    }
  }
  return ROOT;
}
export const unmount = () => { texts.clear(); others.clear(); dirs.clear(); };
const isText = (p: string) => /\.(md|html|csv)$/i.test(p);
const missing = (p: string) => Object.assign(new Error(`Not in the export: ${p}`), { code: 'ENOENT' });

const fs = {
  existsSync: (p: string) => texts.has(p) || others.has(p) || dirs.has(p),
  /** With an encoding, the text. Without one, the zip entry itself, which the browser's Files (files.ts) keeps later. */
  readFileSync(p: string, enc?: string): any {
    const t = texts.get(p);
    if (enc) {
      if (t === undefined) throw missing(p);
      return t;
    }
    const e = others.get(p) ?? (t !== undefined ? ({ path: p, size: t.length, blob: async () => new Blob([t]), text: async () => t } as Entry) : undefined);
    if (!e) throw missing(p);
    return e;
  },
  readdirSync(p: string) {
    const d = dirs.get(p);
    if (!d) throw missing(p);
    return [...d].map(([name, dir]) => ({ name, isDirectory: () => dir, isFile: () => !dir }));
  },
  statSync(p: string) {
    if (!fs.existsSync(p)) throw missing(p);
    return { isFile: () => !dirs.has(p), isDirectory: () => dirs.has(p) };
  },
};
export default fs;
