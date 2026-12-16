// Pure helpers behind the List, Gallery, Timeline and Chart database views.
import { describe, it, expect } from 'vitest';
import { Computer, type Column, type DbInfo, type View } from '../src/shared/dbcore';
import { chartData, chartYCols, niceTicks } from '../src/web/db/views/Chart';
import { cardImage } from '../src/web/db/views/Gallery';
import { rowSpan, shiftDate, spanPatch, daysBetween } from '../src/web/db/views/Timeline';
import { groupValue } from '../src/web/db/views/List';
import { groupRows } from '../src/shared/dbcore';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ListView } from '../src/web/db/views/List';
import { GalleryView } from '../src/web/db/views/Gallery';
import { TimelineView } from '../src/web/db/views/Timeline';
import { ChartView } from '../src/web/db/views/Chart';
import { ExtraViewSettings } from '../src/web/db/views/ViewSettings';
import type { ViewProps } from '../src/web/db/shared';

const schema: Column[] = [
  { id: 'title', name: 'Name', type: 'title' },
  { id: 'region', name: 'Region', type: 'select', options: ['North', 'South', 'West'] },
  { id: 'amount', name: 'Amount', type: 'number', format: 'dollar' },
  { id: 'double', name: 'Double', type: 'formula', formula: 'prop("Amount") * 2' },
  { id: 'note', name: 'Note', type: 'text' },
  { id: 'pics', name: 'Photos', type: 'files' },
  { id: 'done', name: 'Done', type: 'checkbox' },
];
const row = (id: string, title: string, props: Record<string, any>) => ({ id, title, props, created_at: 0, updated_at: 0 });
const db: DbInfo = {
  id: 'db',
  title: 'Sales',
  schema,
  rows: [
    row('a', 'Acme', { region: 'North', amount: 1200 }),
    row('b', 'Bolt', { region: 'South', amount: 800 }),
    row('c', 'Crux', { region: 'North', amount: 300 }),
    row('d', 'Dyno', { amount: 50 }),
  ],
};
const comp = new Computer([db]);
const view = (chart: View['chart']): View => ({ id: 'v', name: 'Chart', type: 'chart', chart });

describe('chartData', () => {
  it('counts rows per group in option order, with an empty group only when it has rows', () => {
    const d = chartData(view({ kind: 'bar', x: 'region' }), schema, db.rows, comp, db)!;
    expect(d.yLabel).toBe('Count');
    expect(d.points.map((p) => [p.label, p.value])).toEqual([['No Region', 1], ['North', 2], ['South', 1], ['West', 0]]);
  });
  it('sums, averages and takes min/max of a number column, formatted like the column', () => {
    const sum = chartData(view({ kind: 'bar', x: 'region', agg: 'sum', y: 'amount' }), schema, db.rows.slice(0, 3), comp, db)!;
    expect(sum.yLabel).toBe('Sum of Amount');
    expect(sum.points.map((p) => [p.label, p.value, p.text])).toEqual([['North', 1500, '$1,500.00'], ['South', 800, '$800.00'], ['West', 0, '$0.00']]);
    const avg = chartData(view({ kind: 'bar', x: 'region', agg: 'average', y: 'amount' }), schema, db.rows.slice(0, 3), comp, db)!;
    expect(avg.points.map((p) => p.value)).toEqual([750, 800, 0]);
    expect(avg.points[2].text).toBe(''); // no rows: no average, shown blank
    const max = chartData(view({ kind: 'bar', x: 'region', agg: 'max', y: 'amount' }), schema, db.rows, comp, db)!;
    expect(max.points.find((p) => p.label === 'North')!.value).toBe(1200);
  });
  it('can sum a formula that gives numbers', () => {
    expect(chartYCols(schema, comp, db).map((c) => c.id)).toEqual(['amount', 'double']);
    const d = chartData(view({ kind: 'donut', x: 'region', agg: 'sum', y: 'double' }), schema, db.rows, comp, db)!;
    expect(d.points.find((p) => p.label === 'North')!.value).toBe(3000);
  });
  it('falls back to a count when the number column is missing, and gives null without an X column', () => {
    expect(chartData(view({ kind: 'bar', x: 'region', agg: 'sum', y: 'note' }), schema, db.rows, comp, db)!.yLabel).toBe('Count');
    expect(chartData(view({ kind: 'bar', x: '' }), schema, db.rows, comp, db)).toBeNull();
    expect(chartData(view(undefined), schema, db.rows, comp, db)).toBeNull();
  });
  it('groups checkboxes into not checked / checked', () => {
    const d = chartData(view({ kind: 'bar', x: 'done' }), schema, db.rows, comp, db)!;
    expect(d.points.map((p) => [p.label, p.value])).toEqual([['Not Done', 4], ['Done', 0]]);
  });
});

describe('niceTicks', () => {
  it('gives round steps that cover the max', () => {
    expect(niceTicks(1500)).toEqual([0, 500, 1000, 1500]);
    expect(niceTicks(7)).toEqual([0, 2, 4, 6, 8]);
    expect(niceTicks(0)).toEqual([0, 1]);
    expect(niceTicks(1)).toEqual([0, 0.25, 0.5, 0.75, 1]);
  });
});

describe('cardImage', () => {
  it('uses the cover colour or image, a files column image, or nothing', () => {
    expect(cardImage({ cover: 'color:coral', props: {} }, 'cover', schema)).toEqual({ color: '#ff7849' });
    expect(cardImage({ cover: 'color:coral', props: {} }, undefined, schema)).toEqual({ color: '#ff7849' });
    expect(cardImage({ cover: 'https://example.com/a.jpg', props: {} }, 'cover', schema)).toEqual({ src: 'https://example.com/a.jpg' });
    expect(cardImage({ cover: null, props: {} }, 'cover', schema)).toBeNull();
    expect(cardImage({ cover: 'color:teal', props: {} }, 'none', schema)).toBeNull();
    const files = [{ name: 'notes.pdf', url: '/files/x/notes.pdf' }, { name: 'IMG_1.JPG', url: '/files/y/IMG_1.JPG' }];
    expect(cardImage({ cover: null, props: { pics: files } }, 'pics', schema)).toEqual({ src: '/files/y/IMG_1.JPG' });
    expect(cardImage({ cover: null, props: { pics: [files[0]] } }, 'pics', schema)).toBeNull();
    expect(cardImage({ cover: null, props: { pics: [{ name: 'x.png', url: 'javascript:alert(1)' }] } }, 'pics', schema)).toBeNull();
  });
});

describe('timeline dates', () => {
  it('shifts a date by days, keeping its time, across month ends', () => {
    expect(shiftDate('2026-01-30', 3)).toBe('2026-02-02');
    expect(shiftDate('2026-03-04T09:30', -4)).toBe('2026-02-28T09:30');
    expect(daysBetween(new Date(2026, 2, 1), new Date(2026, 3, 1))).toBe(31);
  });
  it('reads the span from a range, an end column, or a single day', () => {
    expect(rowSpan({ d: '2026-05-01/2026-05-04' }, 'd')).toEqual({ start: '2026-05-01', end: '2026-05-04' });
    expect(rowSpan({ d: '2026-05-01', e: '2026-05-09' }, 'd', 'e')).toEqual({ start: '2026-05-01', end: '2026-05-09' });
    expect(rowSpan({ d: '2026-05-01' }, 'd', 'e')).toEqual({ start: '2026-05-01', end: '2026-05-01' });
    expect(rowSpan({ d: '2026-05-05', e: '2026-05-01' }, 'd', 'e')).toEqual({ start: '2026-05-05', end: '2026-05-05' });
    expect(rowSpan({}, 'd')).toBeNull();
  });
  it('moving keeps the length; dragging the end changes only the end', () => {
    expect(spanPatch({ d: '2026-05-01/2026-05-04' }, 'd', undefined, 3, 0)).toEqual({ d: '2026-05-04/2026-05-07' });
    expect(spanPatch({ d: '2026-05-01/2026-05-04' }, 'd', undefined, 0, 2)).toEqual({ d: '2026-05-01/2026-05-06' });
    expect(spanPatch({ d: '2026-05-01' }, 'd', undefined, 0, 2)).toEqual({ d: '2026-05-01/2026-05-03' });
    expect(spanPatch({ d: '2026-05-01/2026-05-04' }, 'd', undefined, 0, -10)).toEqual({ d: '2026-05-01' });
    expect(spanPatch({ d: '2026-05-01', e: '2026-05-04' }, 'd', 'e', 3, 0)).toEqual({ d: '2026-05-04', e: '2026-05-07' });
    expect(spanPatch({ d: '2026-05-01', e: '2026-05-04' }, 'd', 'e', 0, 1)).toEqual({ e: '2026-05-05', d: '2026-05-01' });
    expect(spanPatch({ d: '2026-05-01' }, 'd', 'e', 2, 0)).toEqual({ d: '2026-05-03' });
    expect(spanPatch({}, 'd', undefined, 1, 0)).toBeNull();
  });
});

describe('list groups', () => {
  it('a new row in a group gets that group\'s value; empty and date groups give none', () => {
    const groups = groupRows(schema[1], db.rows, comp);
    expect(groups.map((g) => groupValue(schema[1], g))).toEqual([undefined, 'North', 'South', 'West']);
    const checks = groupRows(schema[6], db.rows, comp);
    expect(checks.map((g) => groupValue(schema[6], g))).toEqual([false, true]);
  });
});

// Render each view to HTML on the server side: catches crashes and checks what each one shows.

describe('views render', () => {
  const s2: Column[] = [...schema, { id: 'when', name: 'When', type: 'date' }, { id: 'due', name: 'Due', type: 'date' }];
  const rows = [
    { ...row('a', 'Acme', { region: 'North', amount: 1200, when: '2026-05-01/2026-05-04' }), cover: 'color:gold', head_rev: 1, position: 0 },
    { ...row('b', 'Bolt', { region: 'South', amount: 800 }), cover: null, head_rev: 1, position: 1 },
  ];
  const d2: DbInfo = { id: 'db', title: 'Sales', schema: s2, rows };
  const c2 = new Computer([d2]);
  const props = (v: Partial<View>): ViewProps => ({
    dbId: 'db', view: { id: 'v', name: 'V', type: 'table', ...v } as View, schema: s2, rows, db: d2, comp: c2,
    saveRow: () => {}, addRow: async () => {}, patchView: () => {}, onSettings: () => {}, onEditCol: () => {}, onAddOption: () => {}, tree: [],
  });
  const html = (C: any, v: Partial<View>) => renderToStaticMarkup(createElement(C, props(v)));

  it('list: groups with counts and a per-group New button', () => {
    const h = html(ListView, { type: 'list', groupBy: 'region' });
    expect(h).toContain('List grouped by Region');
    expect(h).toContain('New row in North');
    expect(h).not.toContain('No Region');
    expect(h.indexOf('North')).toBeLessThan(h.indexOf('South'));
    expect(html(ListView, { type: 'list' })).toContain('Acme');
  });
  it('gallery: cover colour on the card', () => {
    const h = html(GalleryView, { type: 'gallery', preview: 'cover' });
    expect(h).toContain('background:#d7a22a');
    expect(html(GalleryView, { type: 'gallery', preview: 'none' })).not.toContain('gal-img');
  });
  it('timeline: a bar for dated rows, the rest under No date, an empty state without a date field', () => {
    const h = html(TimelineView, { type: 'timeline', dateCol: 'when', scale: 'day' });
    expect(h).toContain('Acme, 2026-05-01 to 2026-05-04');
    expect(h).toContain('width:160px'); // 4 days at 40px
    expect(h).toContain('Set Bolt to today');
    expect(html(TimelineView, { type: 'timeline' })).toContain('Choose a date field');
  });
  it('chart: bars with titles and a hidden table of the numbers; donut; empty state', () => {
    const h = html(ChartView, { type: 'chart', chart: { kind: 'bar', x: 'region', agg: 'sum', y: 'amount' } });
    expect(h).toContain('<title>North: $1,200.00</title>');
    expect(h).toContain('<th scope="row">South</th><td>$800.00</td>');
    expect(h).toContain('Sum of Amount by Region');
    const d = html(ChartView, { type: 'chart', chart: { kind: 'donut', x: 'region' } });
    expect(d).toContain('slice seg-0');
    expect(d).toContain('North: 1 (50%)');
    expect(html(ChartView, { type: 'chart', chart: { kind: 'hbar', x: 'region' } })).toContain('class="bar"');
    expect(html(ChartView, { type: 'chart', chart: { kind: 'line', x: 'region' } })).toContain('polyline');
    expect(html(ChartView, { type: 'chart' })).toContain('Choose what to chart');
  });
  it('settings fields for each view type', () => {
    const st = (v: Partial<View>) => renderToStaticMarkup(createElement(ExtraViewSettings, { view: { id: 'v', name: 'V', type: 'table', ...v } as View, schema: s2, onChange: () => {}, comp: c2, db: d2 }));
    expect(st({ type: 'list' })).toContain('Group by');
    expect(st({ type: 'gallery' })).toContain('First image in Photos');
    expect(st({ type: 'timeline' })).toContain('End date');
    const ch = st({ type: 'chart', chart: { kind: 'bar', x: 'region', agg: 'sum', y: 'amount' } });
    expect(ch).toContain('Number column');
    expect(ch).toContain('Double');
    expect(st({ type: 'table' })).toBe('');
  });
});
