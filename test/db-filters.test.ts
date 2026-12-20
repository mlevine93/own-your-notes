import { describe, it, expect } from 'vitest';
import { Computer, applyView, kindOf, aggregate, rowTint, type Column, type DbInfo, type FilterGroup } from '../src/shared/dbcore';
import { ruleLabel, itemLabel, countRules, defaultRule, withOp, opsFor, calcFns, calcText, keyLabel } from '../src/web/db/FilterBar';

const schema: Column[] = [
  { id: 'title', name: 'Title', type: 'title' },
  { id: 'st', name: 'Status', type: 'status', options: ['Not started', 'Reading', 'Done'], groups: { 'Not started': 'todo', Reading: 'doing', Done: 'done' } },
  { id: 'pg', name: 'Pages', type: 'number' },
  { id: 'fin', name: 'Finished', type: 'checkbox' },
  { id: 'tags', name: 'Tags', type: 'multi_select', options: ['Fiction', 'History'] },
  { id: 'due', name: 'Due', type: 'date' },
  { id: 'price', name: 'Price', type: 'number', format: 'dollar' },
];
const row = (id: string, title: string, props: Record<string, unknown>) => ({ id, title, props, created_at: 0, updated_at: 0 });
const db: DbInfo = {
  id: 'db', title: 'Reading list', schema,
  rows: [
    row('a', 'The Overstory', { st: 'Done', pg: 502, fin: true, tags: ['Fiction'], price: 12.5 }),
    row('b', 'Atomic Habits', { st: 'Reading', pg: 320, fin: false, price: 10 }),
    row('c', 'Piranesi', { st: 'Done', pg: 272, fin: true, tags: ['Fiction'] }),
    row('d', 'The Power Broker', { st: 'Not started', pg: 1336, fin: false, tags: ['History'] }),
  ],
};
const comp = new Computer([db]);
const k = (c: Column) => kindOf(c, comp, db);

describe('filter chip labels', () => {
  it('reads like a sentence', () => {
    expect(ruleLabel({ col: 'st', op: 'is', value: 'Done' }, schema, k)).toBe('Status is Done');
    expect(ruleLabel({ col: 'pg', op: 'gt', value: 300 }, schema, k)).toBe('Pages > 300');
    expect(ruleLabel({ col: 'fin', op: 'checked' }, schema, k)).toBe('Finished is checked');
    expect(ruleLabel({ col: 'st', op: 'group_is', value: 'doing' }, schema, k)).toBe('Status is in group In progress');
    expect(ruleLabel({ col: 'tags', op: 'contains', value: 'Fiction' }, schema, k)).toBe('Tags contains Fiction');
    expect(ruleLabel({ col: 'due', op: 'within', value: 'past_week' }, schema, k)).toBe('Due is within past week');
    expect(ruleLabel({ col: 'due', op: 'before', value: 'one_week_ago' }, schema, k)).toBe('Due is before one week ago');
    expect(ruleLabel({ col: 'due', op: 'on_or_after', value: '2026-12-01' }, schema, k)).toBe('Due is on or after 2026-12-01');
    expect(ruleLabel({ col: 'title', op: 'empty' }, schema, k)).toBe('Title is empty');
    expect(ruleLabel({ col: 'st', op: 'is', value: null }, schema, k)).toBe('Status is …');
    expect(ruleLabel({ col: 'gone', op: 'is', value: 'x' }, schema, k)).toBe('');
  });

  it('shows a group in brackets with its own and/or', () => {
    const g: FilterGroup = { mode: 'and', rules: [{ col: 'pg', op: 'gt', value: 300 }, { col: 'fin', op: 'checked' }] };
    expect(itemLabel(g, schema, k)).toBe('(Pages > 300 and Finished is checked)');
    expect(countRules({ mode: 'or', rules: [{ col: 'st', op: 'is', value: 'Done' }, g] })).toBe(3);
    expect(countRules(null)).toBe(0);
  });
});

describe('building rules', () => {
  it('starts a rule with the first operator for the column kind', () => {
    expect(defaultRule(schema[2], k(schema[2]))).toEqual({ col: 'pg', op: 'eq', value: null });
    expect(defaultRule(schema[3], k(schema[3]))).toEqual({ col: 'fin', op: 'checked' });
    expect(opsFor(schema[1], 'select').map((o) => o.op)).toContain('group_is');
    expect(opsFor({ id: 's', name: 'S', type: 'select' }, 'select').map((o) => o.op)).not.toContain('group_is');
  });

  it('keeps a value when the operator changes, except where it no longer fits', () => {
    expect(withOp({ col: 'pg', op: 'gt', value: 300 }, 'lt', schema[2], 'number')).toEqual({ col: 'pg', op: 'lt', value: 300 });
    expect(withOp({ col: 'pg', op: 'gt', value: 300 }, 'empty', schema[2], 'number')).toEqual({ col: 'pg', op: 'empty' });
    expect(withOp({ col: 'due', op: 'is', value: 'today' }, 'within', schema[5], 'date')).toEqual({ col: 'due', op: 'within', value: null });
    expect(withOp({ col: 'st', op: 'is', value: 'Done' }, 'group_is', schema[1], 'select')).toEqual({ col: 'st', op: 'group_is', value: null });
    expect(keyLabel('one_month_from_now')).toBe('one month from now');
  });

  it('an Or filter with a nested And group picks exactly the right rows', () => {
    const where: FilterGroup = {
      mode: 'or',
      rules: [{ col: 'st', op: 'group_is', value: 'doing' }, { mode: 'and', rules: [{ col: 'pg', op: 'gt', value: 300 }, { col: 'fin', op: 'checked' }] }],
    };
    expect(applyView(db, comp, { where }).map((r) => r.title)).toEqual(['The Overstory', 'Atomic Habits']);
  });
});

describe('footer calculations', () => {
  it('offers only calculations that fit the column', () => {
    const num = calcFns('number').map((f) => f.v);
    expect(num).toContain('sum');
    expect(num).not.toContain('checked');
    expect(num).not.toContain('show_original');
    const chk = calcFns('checkbox').map((f) => f.v);
    expect(chk).toContain('percent_checked');
    expect(chk).not.toContain('sum');
    expect(calcFns('text').map((f) => f.v)).toEqual(['count', 'count_values', 'count_unique', 'count_empty', 'count_not_empty', 'percent_empty', 'percent_not_empty']);
  });

  it('formats results: percents, counts, money, dates', () => {
    const vals = (id: string) => db.rows.map((r) => comp.value(r.id, schema.find((c) => c.id === id)!));
    expect(calcText('sum', aggregate('sum', vals('pg'), 'number'), schema[2])).toBe('2430');
    expect(calcText('percent_checked', aggregate('percent_checked', vals('fin'), 'checkbox'), schema[3])).toBe('50%');
    expect(calcText('percent_checked', 1 / 3, schema[3])).toBe('33.33%');
    expect(calcText('sum', aggregate('sum', vals('price'), 'number'), schema[6])).toBe('$22.50');
    // a count is never shown as money
    expect(calcText('count_values', aggregate('count_values', vals('price'), 'number'), schema[6])).toBe('2');
    expect(calcText('average', null, schema[2])).toBe('–');
    expect(calcText('earliest', '2026-01-05', schema[5])).toBe('2026-01-05');
    expect(calcText('date_range', 3, schema[5])).toBe('3 days');
    expect(calcText('date_range', 1, schema[5])).toBe('1 day');
  });
});

describe('conditional row color', () => {
  it('first matching rule wins; rules on removed properties or unknown colors are skipped', () => {
    const colors = [
      { rule: { col: 'gone', op: 'is_empty' as const }, color: 'red' as const },
      { rule: { col: 'pg', op: 'gt' as const, value: 1000 }, color: 'nope' as never },
      { rule: { col: 'st', op: 'is' as const, value: 'Done' }, color: 'green' as const },
      { rule: { col: 'fin', op: 'is' as const, value: 'false' }, color: 'yellow' as const },
      { rule: { col: 'tags', op: 'contains' as const, value: 'Fiction' }, color: 'blue' as const },
    ];
    const tint = (id: string) => rowTint(db, comp, colors as never, db.rows.find((r) => r.id === id)!);
    expect(tint('a')).toBe('green'); // Done, also Fiction: the first rule wins
    expect(tint('b')).toBe('yellow');
    expect(tint('d')).toBe('yellow');
    expect(rowTint(db, comp, undefined, db.rows[0])).toBeNull();
    expect(rowTint(db, comp, [{ rule: { col: 'pg', op: 'gt', value: 5000 }, color: 'red' }], db.rows[0])).toBeNull();
  });
});
