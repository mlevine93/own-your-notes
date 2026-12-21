// "Open my notes in the app" from the Notion Checkup: turns a Notion export into notes kept in this browser,
// with the real importer (src/server/import/notion.ts). Nothing is uploaded.
import { NotionImporter } from '../../server/import/notion';
import { readExport } from '../../shared/unzip-web';
import { openImported } from '../backend';
import { clearFiles, kvDel, kvGet } from '../idb';
import { mount, unmount } from './fs';
import { Files } from './files';
import './screen.css';

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string)[]) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};
const n = (x: number, one: string, many = `${one}s`) => `${x.toLocaleString('en-US')} ${x === 1 ? one : many}`;
/** Let the page draw, at most every 50 ms so big imports aren't slowed down. */
let drawn = 0;
const breathe = async () => {
  if (performance.now() - drawn < 50) return;
  await new Promise((r) => setTimeout(r));
  drawn = performance.now();
};

/** Shows the import and resolves with the page to open once the person is ready to see their notes. */
export async function importScreen(root: HTMLElement): Promise<string | null> {
  const box = el('main', { className: 'imp' });
  root.replaceChildren(box);
  let zips = await kvGet<File[]>('handoff').catch(() => undefined);
  const had = !!(await kvGet('notes.db').catch(() => undefined));
  let note = '';
  for (;;) {
    if (!zips?.length) zips = await pick(box, note);
    if (!zips) return null;
    const add = had ? await addOrReplace(box) : false;
    try {
      const openId = await run(box, zips, add);
      await kvDel('handoff').catch(() => undefined);
      return openId;
    } catch (e) {
      console.warn(e);
      note = `That import stopped: ${(e as Error).message || 'the browser ran out of room'}. Nothing you already had here was changed.`;
      zips = undefined;
      await kvDel('handoff').catch(() => undefined);
    }
  }
}

function pick(box: HTMLElement, note: string): Promise<File[] | undefined> {
  return new Promise((ok) => {
    const input = el('input', { type: 'file', accept: '.zip,application/zip', multiple: true });
    input.onchange = () => input.files?.length && ok([...input.files]);
    const skip = el('button', { className: 'imp-link', type: 'button', textContent: 'Look around with sample notes instead', onclick: () => ok(undefined) });
    box.replaceChildren(
      el('h1', { textContent: 'Open your Notion export' }),
      ...(note ? [el('p', { className: 'imp-bad', textContent: note })] : []),
      el('p', { textContent: 'Pick the .zip Notion gave you. It is read in this browser and never uploaded.' }),
      el('label', { className: 'imp-btn' }, 'Choose your .zip', input),
      skip,
    );
    box.querySelector('.imp-bad')?.setAttribute('role', 'alert');
  });
}

function addOrReplace(box: HTMLElement): Promise<boolean> {
  return new Promise((ok) => {
    box.replaceChildren(
      el('h1', { textContent: 'You already have notes here' }),
      el('p', { textContent: 'An earlier Notion import is kept in this browser, with any changes you made to it.' }),
      el('button', { className: 'imp-btn', type: 'button', textContent: 'Keep them and add this export', onclick: () => ok(true) }),
      el('button', { className: 'imp-link', type: 'button', textContent: 'Erase them and start from this export', onclick: () => ok(false) }),
    );
  });
}

async function run(box: HTMLElement, zips: File[], add: boolean): Promise<string | null> {
  const bar = el('progress', { max: 1, value: 0 });
  bar.setAttribute('aria-label', 'Import progress');
  const status = el('p', { textContent: 'Reading your export…' });
  status.setAttribute('role', 'status');
  box.replaceChildren(el('h1', { textContent: 'Bringing your notes in' }), bar, status, el('p', { className: 'imp-small', textContent: 'This happens on your device. Keep this tab open.' }));
  const step = async (v: number, text: string) => {
    bar.value = v;
    if (status.textContent !== text) status.textContent = text;
    await breathe();
  };

  const entries = await readExport(zips);
  const dir = await mount(entries, (d) => step(d * 0.2, 'Reading your export…'));
  const { db, store, keep } = await openImported(add ? ((await kvGet<Uint8Array>('notes.db')) ?? null) : null);
  try {
    const files = new Files();
    const report = await new NotionImporter(store, files as never, dir).run({
      onPage: (done, total) => step(0.2 + 0.6 * Math.min(1, done / total), `${n(done, 'page')} and rows so far…`),
    });
    if (report.format === 'empty') throw new Error('there are no Notion pages in that file');
    // Pictures first, notes last: until the notes are written, whatever was here before is untouched.
    if (!add) await clearFiles();
    const lost = await files.keepAll((done, total) => step(0.8 + 0.18 * (done / total), `Keeping ${n(total, 'picture or file', 'pictures and files')}…`));
    await step(0.98, 'Saving…');
    await keep();
    const pictures = report.attachments ? await servePictures() : true;
    await finished(box, report, lost, pictures);
    return report.openId;
  } finally {
    db.close();
    unmount();
  }
}

/** The small service worker that shows pictures from this browser's copy (public/files-sw.js). */
async function servePictures(): Promise<boolean> {
  try {
    await navigator.serviceWorker.register('./files-sw.js', { scope: './' });
    if (navigator.serviceWorker.controller) return true;
    return await Promise.race([
      new Promise<boolean>((ok) => navigator.serviceWorker.addEventListener('controllerchange', () => ok(true), { once: true })),
      new Promise<boolean>((ok) => setTimeout(() => ok(!!navigator.serviceWorker.controller), 5000)),
    ]);
  } catch {
    return false;
  }
}

function finished(box: HTMLElement, r: NotionImporter['report'], lost: string[], pictures: boolean): Promise<void> {
  const check = [
    ...lost.map((f) => `"${f}" didn't fit in this browser, so it's missing from this copy.`),
    ...(pictures ? [] : ["This browser won't show the pictures from your export (private windows often block that). The notes are all here."]),
    ...r.warnings,
  ];
  return new Promise((ok) => {
    const go = el('button', { className: 'imp-btn', type: 'button', textContent: 'Open my notes', onclick: () => ok() });
    const list = el('ul', {}, ...check.slice(0, 200).map((w) => el('li', { textContent: w })));
    box.replaceChildren(
      el('h1', { textContent: 'Your notes are in' }),
      el('p', { textContent: `${n(r.pages, 'page')}, ${n(r.databases, 'database')} with ${n(r.rows, 'row')}${r.attachments ? `, and ${n(r.attachments - lost.length, 'picture or file', 'pictures and files')}` : ''}.` }),
      go,
      ...(check.length ? [el('details', {}, el('summary', { textContent: n(check.length, 'thing') + ' to check' }), list)] : []),
      el('p', { className: 'imp-small', textContent: 'This copy lives only in this browser. Clearing your browsing data erases it, so keep your Notion workspace or the .zip. To keep notes for real, run the free app.' }),
    );
    go.focus();
  });
}
