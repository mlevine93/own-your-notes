// Notion-style property filters for a database view: a builder (rules, And/Or, one level of
// groups) and the chips that show the active filters under the toolbar. Also the small pure
// helpers the toolbar and the table footer share (labels, calculations), kept free of DOM code so
// test/db-filters.test.ts can check them.
import {
  OPS, STATUS_OPS, RELATIVE_DAYS, ME, WITHIN, STATUS_GROUP_LABEL, ROLLUP_FNS, isPercentFn, cellText,
  type Column, type FilterGroup, type FilterRule, type FilterOp, type Kind, type RollupFn, type StatusGroup,
  isPersonCol,
} from '../../shared/dbcore';
import './toolbar.css';

/* ---------- pure helpers ---------- */

export const isGroup = (x: FilterRule | FilterGroup): x is FilterGroup => 'rules' in x;

/** Operators offered for a column: status columns also get "is in group". */
export function opsFor(col: Column, kind: Kind) {
  return col.type === 'status' ? STATUS_OPS : OPS[kind];
}

/** "one_week_ago" -> "one week ago" */
export const keyLabel = (k: string) => k.replace(/_/g, ' ');

/** A rule for a column with its first operator and an empty value. */
export function defaultRule(col: Column, kind: Kind): FilterRule {
  const op = opsFor(col, kind)[0];
  return op.needsValue ? { col: col.id, op: op.op, value: null } : { col: col.id, op: op.op };
}

/** Keeps the value when the new operator can use it; a date value can't move between "within" and the rest. */
export function withOp(rule: FilterRule, op: FilterOp, col: Column, kind: Kind): FilterRule {
  const def = opsFor(col, kind).find((o) => o.op === op);
  if (!def?.needsValue) return { col: rule.col, op };
  let value = rule.value ?? null;
  if (kind === 'date' && (op === 'within') !== (rule.op === 'within')) value = null;
  if (op === 'group_is' || rule.op === 'group_is') value = null;
  return { col: rule.col, op, value };
}

function valueLabel(col: Column, rule: FilterRule, kind: Kind): string {
  const v = rule.value;
  if (v === null || v === undefined || v === '') return '…';
  if (rule.op === 'group_is') return STATUS_GROUP_LABEL[v as StatusGroup] ?? String(v);
  if (isPersonCol(col) && v === ME) return 'Me';
  if (kind === 'date') {
    if (rule.op === 'within' || RELATIVE_DAYS[String(v)]) return keyLabel(String(v));
    return cellText({ ...col, type: 'date' }, String(v));
  }
  return String(v);
}

/** Chip text for one rule: "Status is Done", "Pages > 300", "Finished is checked". */
export function ruleLabel(rule: FilterRule, schema: Column[], kindOfCol: (c: Column) => Kind): string {
  const col = schema.find((c) => c.id === rule.col);
  if (!col) return '';
  const kind = kindOfCol(col);
  const op = opsFor(col, kind).find((o) => o.op === rule.op);
  if (!op) return col.name;
  return op.needsValue ? `${col.name} ${op.label} ${valueLabel(col, rule, kind)}` : `${col.name} ${op.label}`;
}

/** Chip text for a top-level item: a rule, or a group in brackets joined by its and/or. */
export function itemLabel(x: FilterRule | FilterGroup, schema: Column[], kindOfCol: (c: Column) => Kind): string {
  if (!isGroup(x)) return ruleLabel(x, schema, kindOfCol);
  const parts = x.rules.map((r) => itemLabel(r, schema, kindOfCol)).filter(Boolean);
  return parts.length ? `(${parts.join(` ${x.mode} `)})` : '';
}

/** Rules in a filter, counting those inside groups. */
export function countRules(g: FilterGroup | null | undefined): number {
  if (!g) return 0;
  return g.rules.reduce((n, x) => n + (isGroup(x) ? countRules(x) : 1), 0);
}

/** Footer calculations for a column of this kind (lists of values are left out). */
export function calcFns(kind: Kind): { v: RollupFn; label: string }[] {
  return ROLLUP_FNS.filter((f) => f.v !== 'show_original' && f.v !== 'show_unique' && (!f.kinds || f.kinds.includes(kind)));
}

/** Text for a calculation result: percents as "50%", counts as plain numbers, sums in the column's format. */
export function calcText(fn: RollupFn, v: unknown, col: Column): string {
  if (v === null || v === undefined) return '–';
  if (isPercentFn(fn) && typeof v === 'number') return `${Math.round(v * 10000) / 100}%`;
  if (fn === 'date_range' && typeof v === 'number') return `${v} ${v === 1 ? 'day' : 'days'}`;
  if (fn.startsWith('count') || fn === 'checked' || fn === 'unchecked') return String(v);
  if (fn === 'earliest' || fn === 'latest') return cellText({ ...col, type: 'date' }, v);
  if (typeof v === 'string') return cellText({ ...col, type: 'date' }, v);
  return cellText(col.type === 'number' || col.type === 'formula' || col.type === 'rollup' ? col : { ...col, type: 'number' }, v);
}

/* ---------- builder ---------- */

export type Ctx = { schema: Column[]; kindOfCol: (c: Column) => Kind };

export function FilterBar({ schema, kindOfCol, where, onChange, onClose }: Ctx & {
  where: FilterGroup | null | undefined;
  /** wait: ms before saving (typing waits for a pause) */
  onChange: (w: FilterGroup | null, wait?: number) => void;
  onClose: () => void;
}) {
  const root: FilterGroup = where ?? { mode: 'and', rules: [] };
  const set = (g: FilterGroup, wait = 0) => onChange(g.rules.length ? g : null, wait);
  return (
    <div className="tb-panel" role="region" aria-label="Filters">
      <div className="tb-panel-head">
        <strong>Filters</strong>
        <button className="btn-quiet" onClick={onClose}>Close</button>
      </div>
      <GroupEditor group={root} depth={0} onChange={set} ctx={{ schema, kindOfCol }} />
    </div>
  );
}

function GroupEditor({ group, depth, onChange, onRemove, ctx }: {
  group: FilterGroup; depth: number; onChange: (g: FilterGroup, wait?: number) => void; onRemove?: () => void; ctx: Ctx;
}) {
  const first = ctx.schema[0];
  const setItem = (i: number, x: FilterRule | FilterGroup, wait = 0) => onChange({ ...group, rules: group.rules.map((y, j) => (j === i ? x : y)) }, wait);
  const removeItem = (i: number) => onChange({ ...group, rules: group.rules.filter((_, j) => j !== i) });
  const addRule = () => first && onChange({ ...group, rules: [...group.rules, defaultRule(first, ctx.kindOfCol(first))] });
  const addGroup = () => first && onChange({ ...group, rules: [...group.rules, { mode: 'and', rules: [defaultRule(first, ctx.kindOfCol(first))] }] });
  const joinName = depth ? 'Group: and or or' : 'And or or';
  return (
    <div className={depth ? 'fb-group nested' : 'fb-group'}>
      {group.rules.map((x, i) => (
        <div className="fb-line" key={i}>
          <div className="fb-join">
            {i === 0 ? 'Where' : i === 1 ? (
              <select className="field" aria-label={joinName} value={group.mode} onChange={(e) => onChange({ ...group, mode: e.target.value as 'and' | 'or' })}>
                <option value="and">And</option>
                <option value="or">Or</option>
              </select>
            ) : group.mode === 'and' ? 'And' : 'Or'}
          </div>
          {isGroup(x) ? (
            <GroupEditor group={x} depth={depth + 1} ctx={ctx} onChange={(g, wait) => (g.rules.length ? setItem(i, g, wait) : removeItem(i))} onRemove={() => removeItem(i)} />
          ) : (
            <RuleEditor rule={x} ctx={ctx} onChange={(r, wait) => setItem(i, r, wait)} onRemove={() => removeItem(i)} />
          )}
        </div>
      ))}
      {!group.rules.length && <p className="muted fb-empty">No filters. Add a rule to show only the rows you want.</p>}
      <div className="fb-add">
        <button className="btn-quiet" onClick={addRule}>+ Add filter rule</button>
        {depth === 0 && <button className="btn-quiet" onClick={addGroup}>+ Add filter group</button>}
        {onRemove && <button className="btn-quiet" onClick={onRemove}>Remove group</button>}
      </div>
    </div>
  );
}

export function RuleEditor({ rule, ctx, onChange, onRemove }: { rule: FilterRule; ctx: Ctx; onChange: (r: FilterRule, wait?: number) => void; onRemove: () => void }) {
  const col = ctx.schema.find((c) => c.id === rule.col);
  const kind = col ? ctx.kindOfCol(col) : 'text';
  const ops = col ? opsFor(col, kind) : [];
  const op = ops.find((o) => o.op === rule.op);
  return (
    <div className="fb-rule">
      <select
        className="field"
        aria-label="Filter property"
        value={col ? rule.col : ''}
        onChange={(e) => {
          const c = ctx.schema.find((x) => x.id === e.target.value);
          if (c) onChange(defaultRule(c, ctx.kindOfCol(c)));
        }}
      >
        {!col && <option value="">Deleted column</option>}
        {ctx.schema.map((c) => <option key={c.id} value={c.id}>{c.name || 'Untitled'}</option>)}
      </select>
      {col && (
        <select className="field" aria-label="Filter condition" value={rule.op} onChange={(e) => onChange(withOp(rule, e.target.value as FilterOp, col, kind))}>
          {ops.map((o) => <option key={o.op} value={o.op}>{o.label}</option>)}
        </select>
      )}
      {col && op?.needsValue && <ValueInput col={col} kind={kind} rule={rule} onChange={onChange} />}
      <button className="btn-quiet fb-x" aria-label="Remove filter rule" title="Remove" onClick={onRemove}>×</button>
    </div>
  );
}

const EXACT = '\u0000exact';

function ValueInput({ col, kind, rule, onChange }: { col: Column; kind: Kind; rule: FilterRule; onChange: (r: FilterRule, wait?: number) => void }) {
  const v = rule.value ?? '';
  const set = (value: string | number | null, wait = 0) => onChange({ ...rule, value }, wait);
  if (rule.op === 'group_is') {
    return (
      <select className="field" aria-label="Filter value" value={String(v)} onChange={(e) => set(e.target.value || null)}>
        <option value="">Choose a group</option>
        {(Object.keys(STATUS_GROUP_LABEL) as StatusGroup[]).map((g) => <option key={g} value={g}>{STATUS_GROUP_LABEL[g]}</option>)}
      </select>
    );
  }
  const options = col.type === 'verification' ? ['Verified', 'Expired'] : col.options;
  if (kind === 'select' && options?.length) {
    return (
      <select className="field" aria-label="Filter value" value={String(v)} onChange={(e) => set(e.target.value || null)}>
        <option value="">Choose an option</option>
        {options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    );
  }
  if (kind === 'number') {
    return <input className="field" type="number" aria-label="Filter value" value={String(v)} onChange={(e) => set(e.target.value === '' ? null : Number(e.target.value), 500)} />;
  }
  if (kind === 'date') {
    if (rule.op === 'within') {
      return (
        <select className="field" aria-label="Filter value" value={String(v)} onChange={(e) => set(e.target.value || null)}>
          <option value="">Choose a period</option>
          {Object.keys(WITHIN).map((k) => <option key={k} value={k}>{keyLabel(k)}</option>)}
        </select>
      );
    }
    const relative = RELATIVE_DAYS[String(v)] ? String(v) : EXACT;
    return (
      <>
        <select className="field" aria-label="Filter date" value={relative} onChange={(e) => set(e.target.value === EXACT ? null : e.target.value)}>
          <option value={EXACT}>Exact date</option>
          {Object.keys(RELATIVE_DAYS).map((k) => <option key={k} value={k}>{keyLabel(k)}</option>)}
        </select>
        {relative === EXACT && <input className="field" type="date" aria-label="Filter value" value={String(v)} onChange={(e) => set(e.target.value || null)} />}
      </>
    );
  }
  if (isPersonCol(col)) {
    // "Me" (whoever is looking) or a name.
    const isMe = v === ME;
    return (
      <>
        <select className="field" aria-label="Filter person" value={isMe ? ME : EXACT} onChange={(e) => set(e.target.value === ME ? ME : null)}>
          <option value={ME}>Me</option>
          <option value={EXACT}>Someone by name</option>
        </select>
        {!isMe && <input className="field" aria-label="Filter value" placeholder="Name" value={String(v)} onChange={(e) => set(e.target.value || null, 500)} />}
      </>
    );
  }
  const listId = kind === 'list' && col.options?.length ? `fb-opts-${col.id}` : undefined;
  return (
    <>
      <input className="field" aria-label="Filter value" placeholder="Value" list={listId} value={String(v)} onChange={(e) => set(e.target.value || null, 500)} />
      {listId && <datalist id={listId}>{col.options!.map((o) => <option key={o} value={o} />)}</datalist>}
    </>
  );
}

/** The active filters as chips under the toolbar; clicking one opens the builder. */
export function FilterChips({ where, schema, kindOfCol, onOpen }: Ctx & { where: FilterGroup | null | undefined; onOpen: () => void }) {
  if (!where?.rules.length) return null;
  const labels = where.rules.map((x) => itemLabel(x, schema, kindOfCol)).filter(Boolean);
  if (!labels.length) return null;
  return (
    <div className="fb-chips" aria-label="Active filters">
      {labels.map((l, i) => (
        <span key={i} className="fb-chip-wrap">
          {i > 0 && <span className="fb-mode">{where.mode}</span>}
          <button className="fb-chip" onClick={onOpen} title="Edit filters">{l}</button>
        </span>
      ))}
    </div>
  );
}
