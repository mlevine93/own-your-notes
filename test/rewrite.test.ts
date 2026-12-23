// Putting AI's rewrite back into the page: only the selected words change, and reminders, mentions
// and colors survive the trip through Markdown.
import { describe, it, expect } from 'vitest';
import { inlineOf, plain, planReplace, selectedBlocks, units, type Block, type Held, type Inline } from '../src/shared/rewrite.js';
import { serverEditor } from '../src/server/editor.js';

const t = (text: string, styles: Record<string, unknown> = {}): Inline => ({ type: 'text', text, styles });
const reminder: Inline = { type: 'datemention', props: { date: '2026-12-24', time: '09:00', remind: true, at: 1798120800000, by: 'u', rid: 'r1' } };
const mention: Inline = { type: 'mention', props: { pageId: '3f2b8c1e-1111-4222-8333-444455556666', title: 'Riverside' } };
const b = (id: string, content: Inline[], type = 'paragraph', extra: Partial<Block> = {}): Block => ({ id, type, props: {}, content, children: [], ...extra });

const ed = serverEditor() as unknown as { blocksToMarkdownLossy(b: unknown[]): string | Promise<string>; tryParseMarkdownToBlocks(m: string): Block[] | Promise<Block[]> };
const parse = async (md: string) => await ed.tryParseMarkdownToBlocks(md);
const text = (x: unknown) => plain(units(x));
/** Select characters [start, end) of a block; no range = all of it. */
const hold = (block: Block, start = 0, end = units(block.content).length): Held => ({ id: block.id!, kind: 'text', start, end, text: text(block.content).slice(start, end) });

async function rewrite(doc: Block[], held: Held[], change: (md: string) => string, now = doc) {
  const md = await ed.blocksToMarkdownLossy(selectedBlocks(doc, held));
  const labels = new Map<Inline, string>();
  for (const c of [reminder, mention]) labels.set(c, text((await parse(await ed.blocksToMarkdownLossy([{ type: 'paragraph', content: [c] }])))[0]?.content).trim());
  return { md, plan: planReplace(now, held, await parse(md), await parse(change(md)), (c) => labels.get(c) ?? '') };
}
const fix = (md: string) => md.replace(/teh/g, 'the').replace(/Teh/g, 'The');

describe('AI Replace', () => {
  it('one selected word: only that word is sent and changed', async () => {
    const p = b('a', [t('Call teh broker ', { textColor: 'red' }), reminder, t(' about '), mention]);
    const { md, plan } = await rewrite([p], [hold(p, 5, 8)], fix);
    expect(md.trim()).toBe('teh');
    expect(plan).toEqual({ updates: [{ id: 'a', content: [t('Call the broker ', { textColor: 'red' }), reminder, t(' about '), mention] }] });
  });
  it('the whole line: reminder, mention and color stay', async () => {
    const p = b('a', [t('Call teh broker ', { textColor: 'red' }), reminder, t(' about '), mention, t(' today')]);
    const { plan } = await rewrite([p], [hold(p)], fix);
    expect(plan!.updates[0].content).toEqual([t('Call the broker ', { textColor: 'red' }), reminder, t(' about '), mention, t(' today')]);
  });
  it('a rewrite that drops the reminder still keeps it, at the end', async () => {
    const p = b('a', [t('Call the broker '), reminder]);
    const { plan } = await rewrite([p], [hold(p)], () => 'Llama al corredor');
    expect(plan!.updates[0].content).toEqual([t('Llama al corredor '), reminder]);
  });
  it('several blocks keep their type: a callout does not become a quote', async () => {
    const doc = [b('a', [t('Teh plan')], 'heading', { props: { level: 2 } }), b('gap', []), b('c', [t('Teh note')], 'callout', { props: { icon: '💡', tone: 'yellow' } }), b('d', [t('Not selected')])];
    const { plan } = await rewrite(doc, [hold(doc[0]), hold(doc[1]), hold(doc[2])], fix);
    expect(plan!.replace).toBeUndefined();
    expect(plan!.updates.map((u) => [u.id, text(u.content)])).toEqual([['a', 'The plan'], ['c', 'The note']]);
  });
  it('a selection across two blocks leaves the ends that were not selected', async () => {
    const doc = [b('a', [t('Keep this. teh first')]), b('c', [t('teh second. Keep that.')])];
    const { plan } = await rewrite(doc, [hold(doc[0], 11), hold(doc[1], 0, 11)], fix);
    expect(plan!.updates.map((u) => text(u.content))).toEqual(['Keep this. the first', 'the second. Keep that.']);
  });
  it('a different shape swaps only the selection; ends, reminders, pictures and nested blocks stay', async () => {
    const pic: Block = { id: 'pic', type: 'image', props: { url: '/files/x.png' }, children: [] };
    const doc = [b('a', [t('Keep this. First point')]), pic, b('c', [t('Second '), reminder, t(' point. Keep that.')], 'paragraph', { children: [b('kid', [t('Nested')])] }), b('z', [t('After')])];
    const held: Held[] = [hold(doc[0], 11), { id: 'pic', kind: 'other', start: 0, end: 0, text: '' }, hold(doc[2], 0, 15)];
    const { plan } = await rewrite(doc, held, () => '- One\n- Two\n- Three');
    expect(plan!.updates).toEqual([]);
    expect(plan!.replace!.ids).toEqual(['a', 'pic', 'c']);
    const out = plan!.replace!.blocks;
    expect(out.map((x) => [x.type, x.content ? text(x.content) : null])).toEqual([
      ['paragraph', 'Keep this. '], ['bulletListItem', 'One'], ['bulletListItem', 'Two'], ['bulletListItem', 'Three'], ['paragraph', '\uFFFC'], ['image', null], ['paragraph', ' Keep that.'],
    ]);
    expect(out[4].content).toEqual([reminder]);
    expect(out[6].children!.map((k) => k.id)).toEqual(['kid']);
  });
  it('a list made from a few words of a line stays inside that line', async () => {
    const p = b('a', [t('Before one two after')]);
    const { plan } = await rewrite([p], [hold(p, 7, 14)], () => '- one\n- two');
    expect(text(plan!.updates[0].content)).toBe('Before one\ntwo after');
  });
  it('typing elsewhere in the line is fine; if the selected words changed, nothing is replaced', async () => {
    const p = b('a', [t('Fix teh plan')]);
    const moved = [b('a', [t('Please Fix teh plan')])];
    const { plan } = await rewrite([p], [hold(p, 4, 7)], fix, moved);
    expect(text(plan!.updates[0].content)).toBe('Please Fix the plan');
    expect((await rewrite([p], [hold(p, 4, 7)], fix, [b('a', [t('Fix our plan')])])).plan).toBeNull();
  });
  it('bold that AI adds is kept, next to colors that were there', async () => {
    const p = b('a', [t('Rent is due', { textColor: 'red' })]);
    const { plan } = await rewrite([p], [hold(p)], () => 'Rent is **due**');
    expect(plan!.updates[0].content).toEqual([t('Rent is ', { textColor: 'red' }), t('due', { textColor: 'red', bold: true })]);
  });
  it('text, links and emoji come apart and back together unchanged', () => {
    const c = [t('Hi 👋 '), { type: 'link', href: 'https://a.co', content: [t('a'), t('b', { bold: true })] }, reminder];
    expect(inlineOf(units(c))).toEqual(c);
  });
});
