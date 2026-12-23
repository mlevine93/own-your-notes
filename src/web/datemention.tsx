// A date in a page ("@tomorrow", "@Dec 24 3pm") and, with "Remind me", a reminder that goes to the
// writer's inbox at that time (9:00 when no time is set). The server keeps a list of reminders from
// the saved page, so a reminder works whatever device the page was written on.
import { useEffect, useState } from 'react';
import { createReactInlineContentSpec } from '@blocknote/react';
import { dateMentionConfig, reminderAt, whenText, type When } from '../shared/when';
import { getSessionMe } from './presence';
import { uuid } from './uuid';
import { ClockIcon } from './icons';

export type DateProps = { date: string; time: string; remind: boolean; at: number; by: string; rid: string };

/** Props for a date chip; a reminder gets its instant, who set it and an id. */
export function dateProps(w: When, remind: boolean, prev?: Partial<DateProps>): DateProps {
  return {
    date: w.date,
    time: w.time ?? '',
    remind,
    at: remind ? reminderAt(w) : 0,
    by: remind ? getSessionMe()?.id ?? prev?.by ?? '' : '',
    rid: remind ? prev?.rid || uuid() : '',
  };
}

// Re-draw once a minute so "Today" and the due colour stay right.
function useMinute() {
  const [, set] = useState(0);
  useEffect(() => {
    const t = setInterval(() => set((n) => n + 1), 60_000);
    return () => clearInterval(t);
  }, []);
}

function DateEditor({ value, onSave, onCancel }: { value: DateProps; onSave: (p: DateProps) => void; onCancel: () => void }) {
  const [date, setDate] = useState(value.date);
  const [time, setTime] = useState(value.time);
  const [remind, setRemind] = useState(value.remind);
  const save = () => date && onSave(dateProps({ date, time: time || undefined }, remind, value));
  return (
    <span
      className="date-edit"
      role="group"
      aria-label="Date"
      contentEditable={false}
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') onCancel();
        if (e.key === 'Enter') {
          e.preventDefault();
          save();
        }
      }}
    >
      <label>
        Day <input className="field" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </label>
      <label>
        Time <input className="field" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
      </label>
      <label className="date-remind">
        <input type="checkbox" checked={remind} onChange={(e) => setRemind(e.target.checked)} /> Remind me {time ? '' : '(at 9:00 AM)'}
      </label>
      <span className="math-actions">
        <button type="button" className="btn-primary btn-small" disabled={!date} onClick={save}>Done</button>
        <button type="button" className="btn-quiet btn-small" onClick={onCancel}>Cancel</button>
      </span>
    </span>
  );
}

function DateChip({ p, onChange }: { p: DateProps; onChange: (p: DateProps) => void }) {
  useMinute();
  const [editing, setEditing] = useState(false);
  const text = p.date ? whenText({ date: p.date, time: p.time || undefined }) : 'No date';
  const due = p.remind && p.at > 0 && p.at <= Date.now();
  return (
    <span className="math-inline">
      <button
        type="button"
        className={`date-mention${p.remind ? ' reminder' : ''}${due ? ' due' : ''}`}
        data-date={p.date}
        aria-label={`${p.remind ? 'Reminder' : 'Date'}: ${text}. Edit`}
        contentEditable={false}
        onMouseDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onClick={() => setEditing(true)}
      >
        {p.remind ? <ClockIcon /> : '@'}
        {text}
      </button>
      {editing && (
        <span className="math-pop">
          <DateEditor
            value={p}
            onSave={(v) => {
              onChange(v);
              setEditing(false);
            }}
            onCancel={() => setEditing(false)}
          />
        </span>
      )}
    </span>
  );
}

export const dateMention = createReactInlineContentSpec(dateMentionConfig, {
  render: ({ inlineContent, updateInlineContent }) => (
    <DateChip p={inlineContent.props as DateProps} onChange={(v) => updateInlineContent({ type: 'datemention', props: v } as never)} />
  ),
});
