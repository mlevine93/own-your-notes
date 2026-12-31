// Filters, totals and groups for Ask, the REST API and the connector (shared/dbquery.ts).
import { describe, it, expect } from 'vitest';
import { runQuery, type DbQuery } from '../src/shared/dbquery.js';
import { Computer, type Column, type DbInfo, type PropValue } from '../src/shared/dbcore.js';

const row = (id: string, title: string, props: Record<string, PropValue>) => ({ id, title, props, icon: null, cover: null, head_rev: 1, position: 0, created_at: 0, updated_at: 0 }) as unknown as DbInfo['rows'][number];
const schema: Column[] = [
  { id: 'title', name: 'Name', type: 'title' },
  { id: 'u', name: 'Units', type: 'number' },
  { id: 'x', name: 'Double', type: 'formula', formula: 'prop("Units") * 2' },
  { id: 'd', name: 'Close', type: 'date' },
  { id: 's', name: 'Stage', type: 'status', options: ['To do', 'Doing', 'Done'], groups: { 'To do': 'todo', Doing: 'doing', Done: 'done' } } as Column,
  { id: 't', name: 'Tags', type: 'multi_select', options: ['A', 'B'] },
  { id: 'k', name: 'Hot', type: 'checkbox' },
  { id: 'b', name: 'Broker', type: 'relation', relation: 'people' },
];
const db: DbInfo = {
  id: 'db', title: 'Deals', schema,
  rows: [
    row('1', 'Oak', { u: 10, d: '2026-12-01', s: 'Doing', t: ['A', 'B'], k: true, b: ['p1'] }),
    row('2', 'Elm', { u: 250, d: '2026-12-28', s: 'Done', t: ['A'], b: ['p2'] }),
    row('3', 'Fir', { u: 30, d: '2027-01-15', s: 'Done', b: ['p1', 'p2'] }),
    row('4', 'Ash', {}),
  ],
};
const people: DbInfo = { id: 'people', title: 'People', schema: [schema[0]], rows: [row('p1', 'Ana Ruiz', {}), row('p2', 'Secret Sam', {})] };
const ask = (q: DbQuery, listed = (_: string) => true) => runQuery(db, new Computer([db, people]), q, listed, new Date(2026, 11, 23));
const names = (q: DbQuery) => ask(q).rows.map((r) => r.title);

describe('questions about a database', () => {
  it('filters by number, computed value, date, status group, checkbox and linked row', () => {
    expect(names({ where: [{ column: 'units', op: 'gt', value: 200 }] })).toEqual(['Elm']);
    expect(names({ where: [{ column: 'Double', op: 'eq', value: '20' }] })).toEqual(['Oak']);
    expect(names({ where: [{ column: 'Close', op: 'within', value: 'next_week' }] })).toEqual(['Elm']);
    expect(names({ where: [{ column: 'Close', op: 'on_or_after', value: '2026-12-01' }, { column: 'Close', op: 'before', value: '2027-01-01' }] })).toEqual(['Oak', 'Elm']);
    expect(names({ where: [{ column: 'Stage', op: 'group_is', value: 'done' }] })).toEqual(['Elm', 'Fir']);
    expect(names({ where: [{ column: 'Hot', op: 'is', value: true }] })).toEqual(['Oak']);
    expect(names({ where: [{ column: 'Broker', op: 'contains', value: 'ana' }] })).toEqual(['Oak', 'Fir']);
    expect(names({ where: [{ column: 'Broker', op: 'contains', value: 'nobody' }] })).toEqual([]);
    expect(names({ match: 'any', where: [{ column: 'Units', op: 'empty' }, { column: 'Units', op: 'lt', value: 20 }] })).toEqual(['Oak', 'Ash']);
  });
  it('sorts by a computed column, empty values last', () => {
    expect(names({ sort: { column: 'Double', direction: 'descending' } })).toEqual(['Elm', 'Fir', 'Oak', 'Ash']);
  });
  it('adds up every matching row and groups', () => {
    expect(ask({ calculate: [{ column: 'Units', fn: 'sum' }, { column: 'Double', fn: 'max' }] }).totals).toEqual({ 'sum of Units': 290, 'max of Double': 500 });
    expect(ask({ group_by: 'Stage', calculate: [{ column: 'Units', fn: 'sum' }] }).groups).toEqual([
      { value: 'Done', rows: 2, 'sum of Units': 280 },
      { value: '(empty)', rows: 1, 'sum of Units': 0 },
      { value: 'Doing', rows: 1, 'sum of Units': 10 },
    ]);
    expect(ask({ group_by: 'Close', date_part: 'month' }).groups!.map((g) => [g.value, g.rows])).toEqual([['(empty)', 1], ['2026-12', 2], ['2027-01', 1]]);
    expect(ask({ group_by: 'Tags' }).groups!.map((g) => [g.value, g.rows])).toEqual([['(empty)', 2], ['A', 2], ['B', 1]]);
  });
  it('linked rows the person can’t see are never named or found', () => {
    const see = (id: string) => id !== 'p2';
    expect(ask({ group_by: 'Broker' }, see).groups!.map((g) => [g.value, g.rows])).toEqual([['(empty)', 2], ['Ana Ruiz', 2]]);
    expect(ask({ where: [{ column: 'Broker', op: 'contains', value: 'Secret' }] }, see).rows).toEqual([]);
  });
  it('a condition that can’t work is an error with the choices, never silently ignored', () => {
    expect(() => ask({ where: [{ column: 'Price', op: 'gt', value: 1 }] })).toThrow('No column called "Price". Columns: Name, Units');
    expect(() => ask({ where: [{ column: 'Units', op: 'contains', value: 1 }] })).toThrow('Units: op is one of eq, ne, gt');
    expect(() => ask({ where: [{ column: 'Units', op: 'gt' }] })).toThrow('needs a value');
    expect(() => ask({ where: [{ column: 'Close', op: 'before', value: 'soon' }] })).toThrow('give a date like');
    expect(() => ask({ where: [{ column: 'Stage', op: 'is', value: 'Lost' }] })).toThrow('Options: To do, Doing, Done');
    expect(() => ask({ calculate: [{ column: 'Name', fn: 'sum' }] })).toThrow('Name: fn is one of count');
  });
});
