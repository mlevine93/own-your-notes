// Puts text that AI rewrote (Markdown) back into the page without touching what the person didn't select,
// and without losing what Markdown can't carry: reminders, mentions, colors, callouts, pictures.
// Works on BlockNote's block JSON; no editor or DOM imports.

type Styles = Record<string, unknown>;
export type Inline = { type: string; text?: string; styles?: Styles; href?: string; props?: Record<string, unknown>; content?: unknown };
export type Block = { id?: string; type: string; props?: Record<string, unknown>; content?: unknown; children?: Block[] };

/** One selected block: characters `start` to `end` of its text (a chip counts as one). */
export type Held = { id: string; kind: 'text' | 'table' | 'other'; start: number; end: number; text: string };

export type Edit = {
  /** New text for blocks that stay where they are. */
  updates: { id: string; content: unknown }[];
  /** Blocks to swap for others, when the rewrite has a different shape (a list from a paragraph). */
  replace?: { ids: string[]; blocks: Block[] };
};

// ---------- a block's text as single characters and chips ----------

type Unit = { ch: string; styles: Styles; href?: string; chip?: Inline };
const CHIP = '\uFFFC';
/** Styles Markdown carries. Any other (color, highlight, underline) has to come from the old text. */
const IN_MARKDOWN = new Set(['bold', 'italic', 'strike', 'code']);

export function units(content: unknown): Unit[] {
  const out: Unit[] = [];
  for (const c of Array.isArray(content) ? (content as Inline[]) : []) {
    if (c.type === 'text') for (const ch of (c.text ?? '').split('')) out.push({ ch, styles: c.styles ?? {} });
    else if (c.type === 'link') out.push(...units(c.content).map((u) => ({ ...u, href: c.href })));
    else out.push({ ch: CHIP, styles: {}, chip: c });
  }
  return out;
}

export const plain = (us: Unit[]) => us.map((u) => u.ch).join('');

const styleKey = (s: Styles) => JSON.stringify(Object.entries(s).filter(([, v]) => v).sort(([a], [b]) => (a < b ? -1 : 1)));

export function inlineOf(us: Unit[]): Inline[] {
  const out: Inline[] = [];
  for (const u of us) {
    if (u.chip) {
      out.push(u.chip);
      continue;
    }
    let list = out;
    if (u.href !== undefined) {
      let link = out[out.length - 1];
      if (link?.type !== 'link' || link.href !== u.href) out.push((link = { type: 'link', href: u.href, content: [] }));
      list = link.content as Inline[];
    }
    const last = list[list.length - 1];
    if (last?.type === 'text' && styleKey(last.styles!) === styleKey(u.styles)) last.text += u.ch;
    else list.push({ type: 'text', text: u.ch, styles: u.styles });
  }
  return out;
}

// ---------- merging a rewrite into the old text ----------

const isReminder = (c: Inline) => c.type === 'datemention' && !!c.props?.remind;
const outsideMarkdown = (s: Styles): Styles => Object.fromEntries(Object.entries(s).filter(([k]) => !IN_MARKDOWN.has(k)));
const inMarkdown = (s: Styles): Styles => Object.fromEntries(Object.entries(s).filter(([k]) => IN_MARKDOWN.has(k)));

/** Puts chips back where their words still are in the rewritten text. Returns the ones that found no place. */
function restoreChips(us: Unit[], chips: Inline[], label: (chip: Inline) => string): { us: Unit[]; left: Inline[] } {
  let out = us;
  const left: Inline[] = [];
  let from = 0;
  for (const chip of chips) {
    const words = label(chip);
    const text = plain(out);
    let at = words ? text.indexOf(words, from) : -1;
    if (at < 0 && words) at = text.indexOf(words);
    if (at < 0) {
      left.push(chip);
      continue;
    }
    out = [...out.slice(0, at), { ch: CHIP, styles: {}, chip }, ...out.slice(at + words.length)];
    from = at + 1;
  }
  return { us: out, left };
}

function words(us: Unit[]): Unit[][] {
  const out: Unit[][] = [];
  const kind = (u: Unit) => (u.chip ? 'chip' : /[\p{L}\p{N}\p{M}'’]/u.test(u.ch) ? 'word' : /\s/.test(u.ch) ? 'space' : 'mark');
  let last = '';
  for (const u of us) {
    const k = kind(u);
    if (k === last && (k === 'word' || k === 'space')) out[out.length - 1].push(u);
    else out.push([u]);
    last = k;
  }
  return out;
}
const same = (a: Unit[], b: Unit[]) => (a[0].chip || b[0].chip ? a[0].chip === b[0].chip : plain(a) === plain(b));

/** Colors, highlights and underlines carry over: to words that stayed, and to words put in place of colored ones. */
function keepStyles(old: Unit[], next: Unit[]): Unit[] {
  const a = words(old);
  const b = words(next);
  let head = 0;
  while (head < a.length && head < b.length && same(a[head], b[head])) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && same(a[a.length - 1 - tail], b[b.length - 1 - tail])) tail++;
  const pair = new Map<number, number>(); // word in next -> word in old
  for (let i = 0; i < head; i++) pair.set(i, i);
  for (let i = 1; i <= tail; i++) pair.set(b.length - i, a.length - i);
  const n = a.length - head - tail;
  const m = b.length - head - tail;
  if (n > 0 && m > 0 && n * m <= 4_000_000) {
    // Longest common run of words between the two middles.
    const w = m + 1;
    const len = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        len[i * w + j] = same(a[head + i], b[head + j]) ? len[(i + 1) * w + j + 1] + 1 : Math.max(len[(i + 1) * w + j], len[i * w + j + 1]);
    for (let i = 0, j = 0; i < n && j < m; ) {
      if (same(a[head + i], b[head + j])) pair.set(head + j++, head + i++);
      else if (len[(i + 1) * w + j] >= len[i * w + j + 1]) i++;
      else j++;
    }
  }
  const out: Unit[] = [];
  let before = -1; // last old word already matched
  for (let j = 0; j < b.length; j++) {
    const i = pair.get(j);
    if (i !== undefined) {
      out.push(...b[j].map((u, k) => (u.chip ? u : { ...u, styles: { ...outsideMarkdown(a[i][k].styles), ...inMarkdown(u.styles) } })));
      before = i;
      continue;
    }
    // New words: take the style of the old words they replace (or, when added, of the words around), if those share one.
    let end = j;
    while (end < b.length && !pair.has(end)) end++;
    const after = end < b.length ? pair.get(end)! : a.length;
    const near = after > before + 1 ? a.slice(before + 1, after) : [a[before], a[after]].filter(Boolean);
    const gone = near.flat().filter((u) => !u.chip && u.ch.trim());
    const styles = gone.map((u) => outsideMarkdown(u.styles));
    const shared = styles.length && styles.every((s) => styleKey(s) === styleKey(styles[0])) ? styles[0] : {};
    for (; j < end; j++) out.push(...b[j].map((u) => (u.chip ? u : { ...u, styles: { ...shared, ...inMarkdown(u.styles) } })));
    j--;
  }
  return out;
}

const chipsIn = (us: Unit[]) => us.flatMap((u) => (u.chip ? [u.chip] : []));

function merge(old: Unit[], next: Unit[], label: (chip: Inline) => string): Unit[] {
  const { us, left } = restoreChips(next, chipsIn(old), label);
  const out = keepStyles(old, us);
  // A reminder the rewrite dropped still has to go off: keep it at the end.
  for (const chip of left.filter(isReminder)) out.push({ ch: ' ', styles: {} }, { ch: CHIP, styles: {}, chip });
  return out;
}

type Table = { rows: { cells: unknown[] }[] };
const cellText = (c: unknown) => (Array.isArray(c) ? c : (c as { content?: unknown })?.content);
const tableShape = (b: Block) => ((b.content as Table)?.rows ?? []).map((r) => r.cells.length).join(',');

function mergeTable(old: Block, next: Block, label: (chip: Inline) => string): unknown {
  const to = next.content as Table;
  const from = old.content as Table;
  return {
    ...from,
    rows: from.rows.map((r, i) => ({
      ...r,
      cells: r.cells.map((c, j) => {
        const content = inlineOf(merge(units(cellText(c)), units(cellText(to.rows[i].cells[j])), label));
        return Array.isArray(c) ? content : { ...(c as object), content };
      }),
    })),
  };
}

// ---------- the selection ----------

export const flat = (bs: Block[]): Block[] => bs.flatMap((b) => [b, ...flat(b.children ?? [])]);

/** The selected part of the page, as blocks: only the selected characters, and only what Markdown can hold. */
export function selectedBlocks(doc: Block[], held: Held[]): Block[] {
  const by = new Map(held.map((h) => [h.id, h]));
  const one = held.filter((h) => h.end > h.start || h.kind !== 'text');
  const walk = (bs: Block[]): Block[] =>
    bs.flatMap((b) => {
      const kids = walk(b.children ?? []);
      const h = by.get(b.id!);
      if (!h || h.kind === 'other' || (h.kind === 'text' && h.end === h.start)) return kids;
      if (h.kind === 'table') return [{ ...b, children: kids }];
      const all = units(b.content);
      const content = inlineOf(all.slice(h.start, h.end));
      // A few words from one block are just words, not a heading or a list item.
      if (one.length === 1 && h.end - h.start < all.length) return [{ type: 'paragraph', content, children: kids }];
      return [{ ...b, content, children: kids }];
    });
  return walk(doc);
}

/** Where the selected words are now, if someone typed since; null when they changed. */
function find(h: Held, b: Block): { start: number; end: number } | null {
  const text = plain(units(b.content));
  if (text.slice(h.start, h.end) === h.text) return h;
  const at = h.text ? text.indexOf(h.text) : -1;
  return at < 0 || text.indexOf(h.text, at + 1) >= 0 ? null : { start: at, end: at + h.text.length };
}

/**
 * How to put `next` (the rewrite, parsed) in place of the selection. `sent` is what was sent, parsed the same
 * way, so shapes compare like for like (a callout is a quote in Markdown). Null when the selected words
 * changed in the meantime: the caller then adds the rewrite below and removes nothing.
 */
export function planReplace(doc: Block[], held: Held[], sent: Block[], next: Block[], label: (chip: Inline) => string): Edit | null {
  const now = new Map(flat(doc).map((b) => [b.id!, b]));
  const at = new Map<string, { start: number; end: number }>();
  for (const h of held) {
    const b = now.get(h.id);
    const spot = b && (h.kind === 'text' ? find(h, b) : JSON.stringify(b.content) === h.text || h.kind === 'other' ? h : null);
    if (!spot) return null;
    at.set(h.id, spot);
  }
  const main = held.filter((h) => h.kind === 'table' || (h.kind === 'text' && h.end > h.start));
  const to = flat(next);
  const put = (h: Held, us: Unit[]) => {
    const b = now.get(h.id)!;
    const all = units(b.content);
    // Markdown writes a callout's icon in front of its words; the block already has it.
    const icon = b.type === 'callout' && b.props?.icon ? `${b.props.icon as string} ` : '';
    if (icon && plain(us).startsWith(icon)) us = us.slice(icon.length);
    const { start, end } = at.get(h.id)!;
    return inlineOf([...all.slice(0, start), ...merge(all.slice(start, end), us, label), ...all.slice(end)]);
  };

  // Some words inside one block: the rewrite goes between the words around them.
  const only = main.length === 1 && main[0].kind === 'text' ? main[0] : null;
  if (only && only.end - only.start < units(now.get(only.id)!.content).length && !to.some((b) => b.content && !Array.isArray(b.content))) {
    const lines = to.filter((b) => Array.isArray(b.content)).map((b) => units(b.content));
    return { updates: [{ id: only.id, content: put(only, lines.flatMap((l, i) => (i ? [{ ch: '\n', styles: {} }, ...l] : l))) }] };
  }

  // Same shape as what was sent: every block stays, only its words change.
  const from = flat(sent);
  const shape = (b: Block) => b.type + (b.type === 'table' ? tableShape(b) : '');
  if (
    from.length === main.length &&
    to.length === main.length &&
    to.every((b, i) => shape(b) === shape(from[i]) && (main[i].kind !== 'table' || (b.type === 'table' && tableShape(now.get(main[i].id)!) === tableShape(b))))
  )
    return {
      updates: main.map((h, i) => ({ id: h.id, content: h.kind === 'table' ? mergeTable(now.get(h.id)!, to[i], label) : put(h, units(to[i].content)) })),
    };

  // A different shape: swap the selected words for the new blocks, and keep everything that wasn't selected.
  const by = new Map(held.map((h) => [h.id, h]));
  const first = held.find((h) => h.kind === 'text' && at.get(h.id)!.start > 0);
  const cut = (b: Block, side: 'head' | 'tail') => {
    const all = units(b.content);
    return inlineOf(side === 'head' ? all.slice(0, at.get(b.id!)!.start) : all.slice(at.get(b.id!)!.end));
  };
  const keep = (b: Block): Block[] => {
    const h = by.get(b.id!);
    if (!h || h.kind === 'other') return [{ ...b, children: (b.children ?? []).flatMap(keep) }];
    const kids = (b.children ?? []).flatMap(keep);
    if (h.kind !== 'text') return kids;
    const tail = cut(b, 'tail');
    return tail.length ? [{ ...b, ...(b.id === first?.id ? { id: undefined } : {}), content: tail, children: kids }] : kids;
  };
  let chips = held.flatMap((h) => {
    if (h.kind === 'other') return [];
    const b = now.get(h.id)!;
    if (h.kind === 'table') return (b.content as Table).rows.flatMap((r) => r.cells.flatMap((c) => chipsIn(units(cellText(c)))));
    const s = at.get(h.id)!;
    return chipsIn(units(b.content).slice(s.start, s.end));
  });
  const place = (b: Block): Block => {
    let content = b.content;
    if (Array.isArray(content)) {
      const r = restoreChips(units(content), chips, label);
      chips = r.left;
      content = inlineOf(r.us);
    }
    return { ...b, id: undefined, content, children: (b.children ?? []).map(place) };
  };
  const fresh = next.map(place);
  const lost = chips.filter(isReminder);
  if (lost.length) fresh.push({ type: 'paragraph', content: lost.flatMap((c, i) => (i ? [{ type: 'text', text: ' ', styles: {} }, c] : [c])), children: [] });

  const tops: Block[] = [];
  const top = (bs: Block[]) => {
    for (const b of bs) if (by.has(b.id!)) tops.push(b); else top(b.children ?? []);
  };
  top(doc);
  const head = first ? [{ ...now.get(first.id)!, content: cut(now.get(first.id)!, 'head'), children: [] }] : [];
  return { updates: [], replace: { ids: tops.map((b) => b.id!), blocks: [...head, ...fresh, ...tops.flatMap(keep)] } };
}
