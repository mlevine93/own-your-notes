// A database's automations: "when a row is added / a property is set to … / every Monday at 9,
// do …". The server runs them (src/server/automations.ts); this panel lists, edits and tests them.
import { useEffect, useState } from 'react';
import { api, type Automation, type AutomationInput, type AutoAction, type AutoTrigger, type TreeItem } from '../api';
import { actionText, triggerText } from '../../shared/automation';
import { BUTTON_ME, BUTTON_NOW, BUTTON_TARGETS, type Column, type PropValue } from '../../shared/dbcore';
import { WEEKDAYS, type Repeat } from '../../shared/repeat';
import './toolbar.css';

const localTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const when = (t: number) => new Date(t).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const COMPUTED = ['title', 'button', 'formula', 'rollup', 'created_time', 'edited_time', 'created_by', 'edited_by', 'unique_id'];

export function AutomationsMenu({ dbId, schema, tree, onClose, onRan }: { dbId: string; schema: Column[]; tree: TreeItem[]; onClose: () => void; onRan: () => void }) {
  const [list, setList] = useState<Automation[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [editing, setEditing] = useState<Automation | 'new' | null>(null);
  const load = () => api.automations(dbId).then(setList).catch((e) => setErr((e as Error).message));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dbId]);
  const run = async (f: () => Promise<unknown>) => {
    setErr(null);
    try {
      await f();
      await load();
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const dbName = (id: string) => tree.find((t) => t.id === id)?.title || 'Untitled';

  return (
    <div className="tb-panel" role="region" aria-label="Automations">
      <div className="tb-panel-head">
        <strong>Automations</strong>
        <button className="btn-quiet" onClick={onClose}>Close</button>
      </div>
      {list && !list.length && !editing && <p className="muted small tpl-help">Do something on its own when a row is added, when a property changes, or on a schedule: set values, add a row, tell people, or send a webhook or Slack message. Changes an automation makes never set off another one.</p>}
      {list && list.length > 0 && (
        <ul className="tpl-list">
          {list.map((a) => (
            <li key={a.id} className="auto-item">
              <div className="auto-head">
                <label className="auto-on">
                  <input type="checkbox" aria-label={`${a.name} on`} checked={a.enabled} onChange={(e) => {
                    const on = e.target.checked;
                    setList((l) => l && l.map((x) => (x.id === a.id ? { ...x, enabled: on } : x))); // shows at once; the reload confirms it
                    void run(() => api.saveAutomation(dbId, a.id, { name: a.name, enabled: on, trigger: a.trigger, actions: a.actions }));
                  }} />
                  <strong>{a.name}</strong>
                </label>
                <button className="btn-quiet btn-small" onClick={() => setEditing(a)}>Edit</button>
                {a.trigger.kind === 'schedule' && <button className="btn-quiet btn-small" onClick={() => void run(async () => { await api.runAutomation(dbId, a.id); onRan(); })}>Run now</button>}
              </div>
              <span className="muted small">{triggerText(a.trigger, schema)}{a.nextAt && a.enabled ? ` · next ${when(a.nextAt)}` : ''}</span>
              <ul className="auto-actions small">
                {a.actions.map((x, i) => <li key={i}>{actionText(x, schema, dbName)}</li>)}
              </ul>
              {a.runs[0] && (
                <span className={`small ${a.runs[0].ok ? 'muted' : 'bad'}`} role="status">
                  Last run {when(a.runs[0].at)}: {a.runs[0].detail}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {editing ? (
        <AutomationForm
          value={editing === 'new' ? null : editing}
          schema={schema}
          tree={tree}
          dbId={dbId}
          onSave={(v) => void run(async () => {
            if (editing === 'new') await api.addAutomation(dbId, v);
            else await api.saveAutomation(dbId, editing.id, v);
            setEditing(null);
          })}
          onDelete={editing === 'new' ? undefined : () => void run(async () => {
            await api.deleteAutomation(dbId, editing.id);
            setEditing(null);
          })}
          onCancel={() => setEditing(null)}
        />
      ) : (
        <button className="btn-quiet" onClick={() => setEditing('new')}>+ New automation</button>
      )}
      {err && <p className="bad small" role="alert">{err}</p>}
    </div>
  );
}

/** A value picker for "set to …": options for selects, checked/unchecked, the person who did it, now, or text. */
function ValueInput({ col, value, onChange, label, forTrigger }: { col: Column | undefined; value: PropValue; onChange: (v: PropValue) => void; label: string; forTrigger?: boolean }) {
  if (!col) return null;
  if (col.type === 'select' || col.type === 'status' || col.type === 'multi_select')
    return (
      <select className="field" aria-label={label} value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value || (forTrigger ? '' : null))}>
        <option value="">{forTrigger ? '(any change)' : '(empty)'}</option>
        {(col.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    );
  if (col.type === 'checkbox')
    return (
      <select className="field" aria-label={label} value={value === true ? 'true' : value === false ? 'false' : ''} onChange={(e) => onChange(e.target.value === '' ? '' : e.target.value === 'true')}>
        {forTrigger && <option value="">(any change)</option>}
        <option value="true">checked</option>
        <option value="false">unchecked</option>
      </select>
    );
  if (forTrigger) return null;
  if (col.type === 'person')
    return (
      <select className="field" aria-label={label} value={value === BUTTON_ME ? BUTTON_ME : ''} onChange={(e) => onChange(e.target.value || [])}>
        <option value={BUTTON_ME}>the person who did it</option>
        <option value="">(empty)</option>
      </select>
    );
  if (col.type === 'date')
    return (
      <select className="field" aria-label={label} value={value === BUTTON_NOW ? BUTTON_NOW : ''} onChange={(e) => onChange(e.target.value || null)}>
        <option value={BUTTON_NOW}>now</option>
        <option value="">(empty)</option>
      </select>
    );
  return <input className="field" aria-label={label} value={value === null || value === undefined ? '' : String(value)} onChange={(e) => onChange(e.target.value)} />;
}

function defaultAction(kind: AutoAction['kind'], schema: Column[]): AutoAction {
  const target = schema.find((c) => BUTTON_TARGETS.includes(c.type));
  const person = schema.find((c) => c.type === 'person');
  switch (kind) {
    case 'set':
      return { kind, col: target?.id ?? '', value: target?.type === 'person' ? BUTTON_ME : target?.type === 'date' ? BUTTON_NOW : target?.type === 'checkbox' ? true : target?.options?.[0] ?? '' };
    case 'add_row':
      return { kind, db: '', title: '' };
    case 'notify':
      return { kind, col: person?.id ?? '', message: '' };
    case 'webhook':
      return { kind, url: '' };
    case 'slack':
      return { kind, url: '', message: '' };
  }
}

function AutomationForm({ value, schema, tree, dbId, onSave, onDelete, onCancel }: {
  value: Automation | null;
  schema: Column[];
  tree: TreeItem[];
  dbId: string;
  onSave: (a: AutomationInput) => void;
  onDelete?: () => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(value?.name ?? '');
  const [trigger, setTrigger] = useState<AutoTrigger>(value?.trigger ?? { kind: 'added' });
  const [actions, setActions] = useState<AutoAction[]>(value?.actions ?? [defaultAction('set', schema)]);
  const watchable = schema.filter((c) => !COMPUTED.includes(c.type));
  const targets = schema.filter((c) => BUTTON_TARGETS.includes(c.type));
  const people = schema.filter((c) => c.type === 'person');
  const dbs = tree.filter((t) => t.kind === 'database');
  const schedule = trigger.kind === 'schedule';
  const rep: Repeat = trigger.kind === 'schedule' ? trigger.repeat : { every: 'week', days: [new Date().getDay()], time: '09:00', tz: localTz() };
  const setRep = (r: Partial<Repeat>) => setTrigger({ kind: 'schedule', repeat: { ...rep, ...r } });
  const setAction = (i: number, a: AutoAction) => setActions(actions.map((x, j) => (j === i ? a : x)));
  const kinds: [AutoAction['kind'], string][] = [
    ['set', 'Set a property'],
    ['add_row', 'Add a row'],
    ['notify', 'Tell people'],
    ['webhook', 'Send a webhook'],
    ['slack', 'Send a Slack message'],
  ];
  return (
    <form
      className="auto-form"
      aria-label="Automation"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({ name, enabled: value?.enabled ?? true, trigger: trigger.kind === 'edited' && (trigger.to === '' || trigger.to === undefined) ? { kind: 'edited', col: trigger.col } : trigger, actions });
      }}
    >
      <label className="lbl">Name (optional)<input className="field" aria-label="Automation name" value={name} onChange={(e) => setName(e.target.value)} placeholder={triggerText(trigger, schema)} /></label>
      <fieldset>
        <legend className="small">When</legend>
        <select className="field" aria-label="When" value={trigger.kind} onChange={(e) => {
          const k = e.target.value as AutoTrigger['kind'];
          setTrigger(k === 'added' ? { kind: 'added' } : k === 'edited' ? { kind: 'edited', col: watchable[0]?.id ?? '*' } : { kind: 'schedule', repeat: rep });
          if (k === 'schedule') setActions(actions.filter((a) => a.kind !== 'set' && a.kind !== 'notify'));
        }}>
          <option value="added">A row is added</option>
          <option value="edited">A property is edited</option>
          <option value="schedule">On a schedule</option>
        </select>
        {trigger.kind === 'edited' && (
          <>
            <select className="field" aria-label="Property" value={trigger.col} onChange={(e) => setTrigger({ kind: 'edited', col: e.target.value })}>
              <option value="*">Any property</option>
              {watchable.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            {trigger.col !== '*' && (
              <ValueInput col={schema.find((c) => c.id === trigger.col)} value={trigger.to ?? ''} forTrigger label="Is set to" onChange={(v) => setTrigger({ kind: 'edited', col: trigger.col, ...(v === '' ? {} : { to: v }) })} />
            )}
          </>
        )}
        {schedule && (
          <div className="auto-sched">
            <select className="field" aria-label="How often" value={rep.every} onChange={(e) => setRep({ every: e.target.value as Repeat['every'] })}>
              <option value="day">Every day</option>
              <option value="week">Every week</option>
              <option value="month">Every month</option>
            </select>
            {rep.every === 'week' && (
              <span className="tpl-days" role="group" aria-label="Days">
                {WEEKDAYS.map((d, i) => (
                  <label key={d} className="tpl-day">
                    <input type="checkbox" checked={(rep.days ?? []).includes(i)} onChange={(e) => setRep({ days: e.target.checked ? [...(rep.days ?? []), i].sort() : (rep.days ?? []).filter((x) => x !== i) })} />
                    {d}
                  </label>
                ))}
              </span>
            )}
            {rep.every === 'month' && <input className="field tpl-num" type="number" min={1} max={31} aria-label="Day of the month" value={rep.monthDay ?? 1} onChange={(e) => setRep({ monthDay: Number(e.target.value) })} />}
            <input className="field" type="time" aria-label="Time" value={rep.time} onChange={(e) => setRep({ time: e.target.value })} />
            <span className="muted small">({rep.tz})</span>
          </div>
        )}
      </fieldset>
      <fieldset>
        <legend className="small">Do</legend>
        {actions.map((a, i) => (
          <div className="auto-action" key={i} role="group" aria-label={`Action ${i + 1}`}>
            <span className="small">{kinds.find(([k]) => k === a.kind)?.[1]}</span>
            {a.kind === 'set' && (
              <>
                <select className="field" aria-label="Property to set" value={a.col} onChange={(e) => setAction(i, { ...defaultAction('set', schema.filter((c) => c.id === e.target.value)), col: e.target.value } as AutoAction)}>
                  {targets.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
                <ValueInput col={schema.find((c) => c.id === a.col)} value={a.value} label="Value" onChange={(v) => setAction(i, { ...a, value: v })} />
              </>
            )}
            {a.kind === 'add_row' && (
              <>
                <select className="field" aria-label="Database" value={a.db} onChange={(e) => setAction(i, { ...a, db: e.target.value })}>
                  <option value="">This database</option>
                  {dbs.filter((d) => d.id !== dbId).map((d) => <option key={d.id} value={d.id}>{d.title || 'Untitled'}</option>)}
                </select>
                <input className="field" aria-label="New row title" placeholder="Title, e.g. Follow up on {Name}" value={a.title} onChange={(e) => setAction(i, { ...a, title: e.target.value })} />
              </>
            )}
            {a.kind === 'notify' && (
              <>
                <select className="field" aria-label="People to tell" value={a.col} onChange={(e) => setAction(i, { ...a, col: e.target.value })}>
                  {people.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
                <input className="field" aria-label="Message" placeholder="Message, e.g. {Name} is closed" value={a.message} onChange={(e) => setAction(i, { ...a, message: e.target.value })} />
              </>
            )}
            {(a.kind === 'webhook' || a.kind === 'slack') && (
              <input className="field" aria-label={a.kind === 'slack' ? 'Slack webhook address' : 'Webhook address'} placeholder={a.kind === 'slack' ? 'https://hooks.slack.com/services/…' : 'https://…'} value={a.url} onChange={(e) => setAction(i, { ...a, url: e.target.value })} />
            )}
            {a.kind === 'slack' && <input className="field" aria-label="Slack message" placeholder="Message, e.g. {Name} closed" value={a.message} onChange={(e) => setAction(i, { ...a, message: e.target.value })} />}
            <button type="button" className="btn-quiet btn-small" aria-label={`Remove action ${i + 1}`} onClick={() => setActions(actions.filter((_, j) => j !== i))}>×</button>
          </div>
        ))}
        <select
          className="field"
          aria-label="Add an action"
          value=""
          onChange={(e) => e.target.value && setActions([...actions, defaultAction(e.target.value as AutoAction['kind'], schema)])}
        >
          <option value="">+ Add an action…</option>
          {kinds
            .filter(([k]) => !(schedule && (k === 'set' || k === 'notify')))
            .filter(([k]) => !(k === 'set' && !targets.length) && !(k === 'notify' && !people.length))
            .map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <p className="muted small">In titles and messages, {'{Property name}'} puts in the row’s value, e.g. {'{Name}'}.</p>
      </fieldset>
      <div className="tpl-repeat-actions">
        <button className="btn-primary btn-small" type="submit" disabled={!actions.length}>Save</button>
        {onDelete && <button className="btn-quiet btn-small" type="button" onClick={onDelete}>Delete</button>}
        <button className="btn-quiet btn-small" type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
