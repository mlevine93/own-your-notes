// The Notion Checkup page (site/checkup.html). Reads a Notion export in the browser, shows the count and draws
// the share card. Built into dist/site/checkup.js by scripts/build-site.mjs. Makes no network requests.
import { checkExport, share, SOLO_CAP, TEAM_CAP, type Checkup } from '../shared/checkup';
import { readExport } from '../shared/unzip-web';
import { kvSet } from '../demo/idb';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const num = (n: number) => n.toLocaleString('en-US');
const many = (n: number, one: string, more = `${one}s`) => `${num(n)} ${n === 1 ? one : more}`;

const input = $<HTMLInputElement>('zip');
const drop = $('drop');
const start = $('start');
const working = $('working');
const bar = $<HTMLProgressElement>('bar');
const problem = $('problem');
const result = $('result');
const canvas = $<HTMLCanvasElement>('card');
const PAGE = document.querySelector<HTMLLinkElement>('link[rel=canonical]')!.href;

let files: File[] = [];
let found: Checkup | null = null;

function show(which: 'start' | 'working' | 'result') {
  start.hidden = which !== 'start';
  working.hidden = which !== 'working';
  result.hidden = which !== 'result';
}

async function check(picked: File[]) {
  problem.textContent = '';
  if (!picked.length) return;
  if (picked.some((f) => !/\.zip$/i.test(f.name))) {
    problem.textContent = "That isn't a .zip file. If your Mac unzipped the export, right-click the folder and choose Compress, then pick the new .zip.";
    return;
  }
  show('working');
  bar.value = 0;
  let drawn = performance.now();
  try {
    const r = await checkExport(await readExport(picked), async (done) => {
      if (performance.now() - drawn < 50) return;
      bar.value = done;
      await new Promise((ok) => setTimeout(ok));
      drawn = performance.now();
    });
    files = picked;
    found = r;
    render(r);
    show('result');
    $('headline').focus({ preventScroll: true });
    result.scrollIntoView({ block: 'start' });
  } catch (e) {
    show('start');
    problem.textContent = (e as Error).message || "This browser couldn't read that file. Try again on a computer.";
  } finally {
    input.value = ''; // picking the same file again still counts as a change
  }
}

/** What the count means for the kind of workspace the person says they have. */
function verdict(r: Checkup, kind: string): string {
  const part = (cap: number) => (share(r.blocks, cap).endsWith('%') ? `about ${share(r.blocks, cap)} of` : `about ${share(r.blocks, cap)}`);
  const full = 'Once you hit the limit, Notion gives you three days. After that you can edit what you have, but not add to it.';
  switch (kind) {
    case 'new':
      return r.blocks < SOLO_CAP
        ? `You've used ${part(SOLO_CAP)} your 5,000 blocks. That leaves room for about ${num(SOLO_CAP - r.blocks)} more, or fewer if you've ever deleted things, because deleting doesn't give blocks back.`
        : `This export alone is ${part(SOLO_CAP)} your 5,000 blocks. ${full}`;
    case 'old':
      return "You're in the clear. Free one-person workspaces made before November 23, 2026 have no block limit. Bring in a second member and the limit is 1,000 blocks.";
    case 'team':
      return r.blocks < TEAM_CAP
        ? `Free workspaces with two or more members get 1,000 blocks. You've used ${part(TEAM_CAP)} that.`
        : `Free workspaces with two or more members get 1,000 blocks. This export is ${part(TEAM_CAP)} that. ${full}`;
    case 'paid':
      return 'Paid Notion plans have no block limit, so this number is just for fun.';
    default:
      return `That's ${part(SOLO_CAP)} the 5,000 blocks a new free one-person Notion workspace gets. Does that limit apply to you? Pick your plan.`;
  }
}

function leftOut(r: Checkup): [string, string][] {
  const out: [string, string][] = [];
  if (r.databases)
    out.push([
      r.databases === 1 ? 'The setup of your database' : `The setup of your ${num(r.databases)} databases`,
      "You get the values, not the formulas and rollups that made them. Notion exports one view per database, never all of them, and form views can't be exported.",
    ]);
  if (r.missingLinks)
    out.push([
      r.missingLinks === 1 ? '1 page or database your notes link to' : `${num(r.missingLinks)} pages or databases your notes link to`,
      "Your pages link to them, but they aren't in this file. They may be linked views, or pages that weren't part of the export.",
    ]);
  if (r.format === 'markdown') out.push(['Comments, page icons and covers', "The Markdown & CSV export doesn't have them. The HTML export has icons and covers, and can include comments."]);
  out.push(['Older versions of your pages', "The export is how your pages look today. Page history stays in Notion."]);
  return out;
}

function render(r: Checkup) {
  $('headline').textContent = `About ${many(r.blocks, 'block')}`;
  const picked = document.querySelector<HTMLInputElement>('input[name=plan]:checked');
  if (picked) picked.checked = false;
  $('verdict').textContent = verdict(r, '');
  $('closer').textContent =
    r.format === 'html'
      ? "Counted from the block ids in Notion's HTML export. Notion's own number is likely higher, because it also counts blocks you've deleted."
      : "This is a rough count: Markdown leaves out empty lines and column layouts. Export as HTML for a closer one. Notion's own number is likely higher, because it also counts blocks you've deleted.";
  $('left').replaceChildren(
    ...leftOut(r).map(([title, why]) => {
      const li = document.createElement('li');
      const b = document.createElement('strong');
      b.textContent = title;
      li.append(b, why);
      return li;
    }),
  );
  draw(r);
}

const tally = (r: Checkup) => [many(r.pages, 'page'), many(r.databases, 'database'), many(r.rows, 'row')].join('  ·  ');

/** The card people share. Counts only: no page titles, names or words from the notes. */
function draw(r: Checkup) {
  const c = canvas.getContext('2d')!;
  const font = (w: number, px: number) => (c.font = `${w} ${px}px "Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif`);
  const box = (x: number, y: number, w: number, h: number, rad: number, fill: string, line?: number) => {
    c.beginPath();
    c.roundRect(x, y, w, h, rad);
    c.fillStyle = fill;
    c.fill();
    if (line) { c.lineWidth = line; c.strokeStyle = '#101820'; c.stroke(); }
  };
  c.textBaseline = 'alphabetic';
  c.textAlign = 'left';
  box(0, 0, 1200, 630, 0, '#f7f5ef');
  box(24, 24, 1152, 582, 0, '#ffffff', 4);
  // Brand mark
  // (the drawing in site/favicon.svg, on its 64-unit grid)
  c.save();
  c.translate(72, 70);
  c.scale(52 / 64, 52 / 64);
  box(1, 1, 62, 62, 15, '#aa0000', 2);
  c.fillStyle = '#ffffff';
  c.fill(new Path2D('M18 11h28a6 6 0 0 1 6 6v20L36 53H18a6 6 0 0 1-6-6V17a6 6 0 0 1 6-6z'));
  c.fillStyle = '#b3995d';
  c.fill(new Path2D('M52 37H40a4 4 0 0 0-4 4v12z'));
  c.lineWidth = 5.5;
  c.lineCap = 'round';
  c.strokeStyle = '#aa0000';
  c.stroke(new Path2D('M21 23h22M21 33h11'));
  c.restore();
  c.fillStyle = '#101820';
  font(800, 32);
  c.fillText('Notion Checkup', 142, 107);

  const big = num(r.blocks);
  let px = 168;
  do c.font = `800 ${px}px "Archivo Heading", "Segoe UI", system-ui, sans-serif`; while (c.measureText(big).width > 760 && (px -= 8));
  c.fillText(big, 68, 300);
  const w = c.measureText(big).width;
  font(750, 44);
  c.fillText(r.blocks === 1 ? 'block' : 'blocks', 68 + w + 24, 260);
  c.fillStyle = '#5a5448';
  c.fillText('in my Notion', 68 + w + 24, 300 + 6);

  // The bar runs to the cap; past it, the cap is a mark part-way along.
  const x = 72, y = 366, len = 1056, h = 40;
  const over = r.blocks > SOLO_CAP;
  box(x, y, len, h, 20, '#f1e9d6', 3);
  c.save();
  c.beginPath();
  c.roundRect(x, y, len, h, 20);
  c.clip();
  c.fillStyle = '#aa0000';
  c.fillRect(x, y, over ? len : Math.max(12, (r.blocks / SOLO_CAP) * len), h);
  c.restore();
  c.beginPath();
  c.roundRect(x, y, len, h, 20);
  c.lineWidth = 3;
  c.strokeStyle = '#101820';
  c.stroke();
  if (over) {
    const at = x + Math.max(24, (SOLO_CAP / r.blocks) * len);
    c.fillStyle = '#101820';
    c.fillRect(at - 3, y - 12, 6, h + 24);
  }
  c.fillStyle = '#101820';
  font(750, 34);
  const s = share(r.blocks);
  c.fillText(s.endsWith('%') ? `${s} of the 5,000 in a new free solo Notion` : `${s} the 5,000 in a new free solo Notion`, 72, 462);
  c.fillStyle = '#5a5448';
  font(600, 28);
  c.fillText(tally(r), 72, 508);
  font(700, 26);
  c.fillStyle = '#aa0000';
  c.fillText(`Check yours: ${PAGE.replace(/^https?:\/\//, '')}`, 72, 566);
  font(500, 22);
  c.fillStyle = '#5a5448';
  c.textAlign = 'right';
  c.fillText('Estimated from an export', 1128, 566);
  canvas.setAttribute('aria-label', `Share card: ${big} blocks in my Notion, ${s} of the 5,000 in a new free solo Notion. ${tally(r)}.`);
}

const png = () => new Promise<File>((ok, bad) => canvas.toBlob((b) => (b ? ok(new File([b], 'notion-checkup.png', { type: 'image/png' })) : bad(new Error('no image'))), 'image/png'));
const words = (r: Checkup) => `My Notion has about ${many(r.blocks, 'block')}. New free one-person workspaces stop at 5,000. Check yours:`;
const said = (t: string) => ($('said').textContent = t);

input.addEventListener('change', () => void check([...(input.files ?? [])]));
for (const t of ['dragenter', 'dragover'] as const) document.addEventListener(t, (e) => {
  if (!e.dataTransfer?.types.includes('Files')) return;
  e.preventDefault();
  drop.classList.add('over');
});
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) drop.classList.remove('over'); });
document.addEventListener('drop', (e) => {
  if (!e.dataTransfer?.files.length) return;
  e.preventDefault();
  drop.classList.remove('over');
  if (working.hidden) void check([...e.dataTransfer.files]);
});
for (const r of document.querySelectorAll<HTMLInputElement>('input[name=plan]')) r.addEventListener('change', () => { if (found) $('verdict').textContent = verdict(found, r.value); });

$('save').addEventListener('click', async () => {
  const f = await png();
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(f), download: f.name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  said('Image saved.');
});
$('copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(`${words(found!)} ${PAGE}`);
    said('Copied. Paste it next to your image.');
  } catch {
    said(`Your browser blocked copying. The link is ${PAGE}`);
  }
});
// Phones: hand the picture and words straight to the share sheet. Hidden where the browser can't.
const shareBtn = $('share');
try {
  shareBtn.hidden = !navigator.canShare?.({ files: [new File([''], 'x.png', { type: 'image/png' })] });
} catch {
  shareBtn.hidden = true;
}
shareBtn.addEventListener('click', async () => {
  try {
    await navigator.share({ files: [await png()], text: `${words(found!)} ${PAGE}` });
  } catch (e) {
    if ((e as Error).name !== 'AbortError') said("Sharing didn't work here. Save the image instead.");
  }
});
$('again').addEventListener('click', () => { show('start'); start.scrollIntoView({ block: 'center' }); });

$('open').addEventListener('click', async () => {
  const b = $<HTMLButtonElement>('open');
  b.disabled = true;
  b.textContent = 'Opening…';
  // The app reads the file from this browser's storage. If it can't be kept there, the app asks for it again.
  await kvSet('handoff', files).catch(() => undefined);
  location.href = 'try/?import';
});
// Coming back with the Back button shows this page as it was left.
addEventListener('pageshow', () => { const b = $<HTMLButtonElement>('open'); b.disabled = false; b.textContent = 'Open my notes'; });

input.disabled = false;
