// A database's templates: new rows can start from one, one can be the default for every new row,
// and one can repeat (make a row every day, week or month).
import { useEffect, useState } from 'react';
import { api, type RowTemplate, type Repeat } from '../api';
import { navigate } from '../router';
import { WEEKDAYS, repeatText } from '../../shared/repeat';
import type { Column } from '../../shared/dbcore';
import './toolbar.css';

const localTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const when = (t: number) => new Date(t).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export function TemplatesMenu({ dbId, schema, onClose, onMade }: {
  dbId: string;
  schema: Column[];
  onClose: () => void;
  /** a row was made from a template (the database reloads) */
  onMade: () => void;
}) {
  const [list, setList] = useState<RowTemplate[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [repeatFor, setRepeatFor] = useState<RowTemplate | null>(null);
  const load = () => api.rowTemplates(dbId).then(setList).catch((e) => setErr((e as Error).message));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dbId]);
  const run = async (f: () => Promise<unknown>) => {
    setErr(null);
    try {
      await f();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  return (
    <div className="tb-panel" role="region" aria-label="Templates">
      <div className="tb-panel-head">
        <strong>Templates</strong>
        <button className="btn-quiet" onClick={onClose}>Close</button>
      </div>
      {list && !list.length && <p className="muted small tpl-help">A template is a row you copy: its values and its page. Make one, then start new rows from it, or make it the default for every new row.</p>}
      {list && list.length > 0 && (
        <ul className="tpl-list">
          {list.map((t) => (
            <li key={t.id} className="tpl-item">
              <button
                className="link tpl-use"
                title="New row from this template"
                onClick={() => void run(async () => {
                  const row = await api.create({ parentId: dbId, title: '', templateId: t.id });
                  onMade();
                  navigate(`/p/${row.id}`);
                })}
              >
                {t.icon ? `${t.icon} ` : ''}{t.title || 'Untitled template'}
              </button>
              {t.isDefault && <span className="tpl-badge">Default</span>}
              {t.repeat && <span className="muted small tpl-rep">{repeatText(t.repeat)}{t.nextAt ? ` · next ${when(t.nextAt)}` : ''}</span>}
              <span className="tpl-actions">
                <button className="btn-quiet btn-small" onClick={() => navigate(`/p/${t.id}`)}>Edit</button>
                <button className="btn-quiet btn-small" onClick={() => void run(async () => setList(await api.setDefaultTemplate(dbId, t.isDefault ? null : t.id)))}>
                  {t.isDefault ? 'Remove default' : 'Set as default'}
                </button>
                <button className="btn-quiet btn-small" aria-expanded={repeatFor?.id === t.id} onClick={() => setRepeatFor(repeatFor?.id === t.id ? null : t)}>Repeat…</button>
              </span>
              {repeatFor?.id === t.id && (
                <RepeatForm
                  value={t.repeat}
                  schema={schema}
                  onCancel={() => setRepeatFor(null)}
                  onSave={(r) => void run(async () => {
                    setList(await api.setTemplateRepeat(dbId, t.id, r));
                    setRepeatFor(null);
                  })}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {err && <div className="error-banner" role="alert">{err}</div>}
      <div className="fb-add">
        <button
          className="btn-quiet"
          onClick={() => void run(async () => {
            const t = await api.addRowTemplate(dbId, '');
            navigate(`/p/${t.id}`);
          })}
        >
          + New template
        </button>
      </div>
    </div>
  );
}

function RepeatForm({ value, schema, onSave, onCancel }: { value: Repeat | null; schema: Column[]; onSave: (r: Repeat | null) => void; onCancel: () => void }) {
  const today = new Date();
  const [every, setEvery] = useState<Repeat['every']>(value?.every ?? 'week');
  const [days, setDays] = useState<number[]>(value?.days ?? [today.getDay()]);
  const [monthDay, setMonthDay] = useState(value?.monthDay ?? today.getDate());
  const [time, setTime] = useState(value?.time ?? '09:00');
  const dateCols = schema.filter((c) => c.type === 'date');
  const [dateCol, setDateCol] = useState<string>(value?.dateCol ?? dateCols[0]?.id ?? '');
  const tz = value?.tz ?? localTz();
  return (
    <form
      className="tpl-repeat"
      aria-label="Repeat"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({ every, time, tz, ...(every === 'week' ? { days } : {}), ...(every === 'month' ? { monthDay } : {}), dateCol: dateCol || null });
      }}
    >
      <label>
        Make a new row every{' '}
        <select value={every} onChange={(e) => setEvery(e.target.value as Repeat['every'])} aria-label="How often">
          <option value="day">day</option>
          <option value="week">week</option>
          <option value="month">month</option>
        </select>
      </label>
      {every === 'week' && (
        <div className="tpl-days" role="group" aria-label="Days">
          {WEEKDAYS.map((d, i) => (
            <label key={d} className="tpl-day">
              <input type="checkbox" checked={days.includes(i)} onChange={(e) => setDays(e.target.checked ? [...days, i].sort() : days.filter((x) => x !== i))} />
              {d}
            </label>
          ))}
        </div>
      )}
      {every === 'month' && (
        <label>
          on day <input className="field tpl-num" type="number" min={1} max={31} value={monthDay} onChange={(e) => setMonthDay(Number(e.target.value))} aria-label="Day of the month" />
        </label>
      )}
      <label>
        at <input className="field" type="time" value={time} onChange={(e) => setTime(e.target.value)} aria-label="Time" />
        <span className="muted small"> ({tz})</span>
      </label>
      {dateCols.length > 0 && (
        <label>
          Put the day in{' '}
          <select value={dateCol} onChange={(e) => setDateCol(e.target.value)} aria-label="Date column">
            <option value="">(nowhere)</option>
            {dateCols.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
      )}
      <div className="tpl-repeat-actions">
        <button className="btn-primary btn-small" type="submit" disabled={every === 'week' && !days.length}>Save</button>
        {value && <button className="btn-quiet btn-small" type="button" onClick={() => onSave(null)}>Stop repeating</button>}
        <button className="btn-quiet btn-small" type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
