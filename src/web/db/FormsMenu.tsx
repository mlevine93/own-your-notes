// A database's forms: a public page whose answers become new rows. Pick the questions (one per
// property), share the link, close it when you're done.
import { useEffect, useState } from 'react';
import { api, type DbForm, type FormInput, type FormQuestion } from '../api';
import { formable } from '../../shared/form';
import type { Column } from '../../shared/dbcore';
import './toolbar.css';

const linkOf = (f: DbForm) => `${location.origin}/f/${f.token}`;

export function FormsMenu({ dbId, dbTitle, schema, onClose }: { dbId: string; dbTitle: string; schema: Column[]; onClose: () => void }) {
  const [list, setList] = useState<DbForm[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [editing, setEditing] = useState<DbForm | 'new' | null>(null);
  const [copied, setCopied] = useState('');
  const load = () => api.forms(dbId).then(setList).catch((e) => setErr((e as Error).message));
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
  const input = (f: DbForm): FormInput => ({ title: f.title, description: f.description, questions: f.questions, signedIn: f.signedIn, open: f.open });

  return (
    <div className="tb-panel" role="region" aria-label="Forms">
      <div className="tb-panel-head">
        <strong>Forms</strong>
        <button className="btn-quiet" onClick={onClose}>Close</button>
      </div>
      {list && !list.length && !editing && <p className="muted small tpl-help">A form is a page anyone with its link can fill in; each answer becomes a new row here. No account needed to answer, unless you ask for one.</p>}
      {list && list.length > 0 && (
        <ul className="tpl-list">
          {list.map((f) => (
            <li key={f.id} className="auto-item">
              <div className="auto-head">
                <label className="auto-on">
                  <input
                    type="checkbox"
                    aria-label={`${f.title} taking answers`}
                    checked={f.open}
                    onChange={(e) => {
                      const on = e.target.checked;
                      setList((l) => l && l.map((x) => (x.id === f.id ? { ...x, open: on } : x)));
                      void run(() => api.saveForm(dbId, f.id, { ...input(f), open: on }));
                    }}
                  />
                  <strong>{f.title}</strong>
                </label>
                <span className="muted small">{f.responses} {f.responses === 1 ? 'answer' : 'answers'}</span>
                <button className="btn-quiet btn-small" onClick={() => setEditing(f)}>Edit</button>
              </div>
              <div className="form-link">
                <input className="field" readOnly aria-label={`Link to ${f.title}`} value={linkOf(f)} onFocus={(e) => e.target.select()} />
                <button
                  className="btn-quiet btn-small"
                  onClick={() => void navigator.clipboard.writeText(linkOf(f)).then(() => setCopied(f.id), () => setErr('Couldn’t copy: select the link and copy it.'))}
                >
                  {copied === f.id ? 'Copied' : 'Copy link'}
                </button>
                <a className="btn-quiet btn-small" href={linkOf(f)} target="_blank" rel="noopener noreferrer">Open ↗</a>
              </div>
              {!f.open && <span className="small muted">Closed: the link shows that it isn’t taking answers.</span>}
            </li>
          ))}
        </ul>
      )}
      {editing ? (
        <FormEditor
          value={editing === 'new' ? null : editing}
          dbTitle={dbTitle}
          schema={schema}
          onSave={(v) => void run(async () => {
            if (editing === 'new') await api.addForm(dbId, v);
            else await api.saveForm(dbId, editing.id, v);
            setEditing(null);
          })}
          onNewLink={editing === 'new' ? undefined : () => void run(async () => {
            await api.newFormLink(dbId, editing.id);
            setEditing(null);
          })}
          onDelete={editing === 'new' ? undefined : () => void run(async () => {
            await api.deleteForm(dbId, editing.id);
            setEditing(null);
          })}
          onCancel={() => setEditing(null)}
        />
      ) : (
        <button className="btn-quiet" onClick={() => setEditing('new')}>+ New form</button>
      )}
      {err && <p className="bad small" role="alert">{err}</p>}
    </div>
  );
}

function FormEditor({ value, dbTitle, schema, onSave, onNewLink, onDelete, onCancel }: {
  value: DbForm | null;
  dbTitle: string;
  schema: Column[];
  onSave: (f: FormInput) => void;
  onNewLink?: () => void;
  onDelete?: () => void;
  onCancel: () => void;
}) {
  const cols = schema.filter(formable);
  const [title, setTitle] = useState(value?.title ?? dbTitle);
  const [description, setDescription] = useState(value?.description ?? '');
  const [signedIn, setSignedIn] = useState(value?.signedIn ?? false);
  const [qs, setQs] = useState<Record<string, FormQuestion>>(() =>
    Object.fromEntries((value?.questions ?? cols.filter((c) => c.type === 'title').map((c) => ({ col: c.id, required: true }))).map((q) => [q.col, q])),
  );
  const toggle = (c: Column, on: boolean) => setQs((cur) => {
    const next = { ...cur };
    if (on) next[c.id] = { col: c.id };
    else delete next[c.id];
    return next;
  });
  const patch = (id: string, p: Partial<FormQuestion>) => setQs((cur) => ({ ...cur, [id]: { ...cur[id], ...p } }));
  const ordered = cols.filter((c) => qs[c.id]).map((c) => qs[c.id]);
  return (
    <form
      className="auto-form"
      aria-label="Form"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({ title, description, questions: ordered, signedIn, open: value?.open ?? true });
      }}
    >
      <label className="lbl">Title<input className="field" aria-label="Form title" value={title} onChange={(e) => setTitle(e.target.value)} required /></label>
      <label className="lbl">Description (optional)<textarea className="field" aria-label="Form description" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} /></label>
      <fieldset>
        <legend className="small">Questions (one per property)</legend>
        {cols.map((c) => (
          <div className="auto-action" key={c.id} role="group" aria-label={`Question ${c.name}`}>
            <label className="form-ask"><input type="checkbox" checked={!!qs[c.id]} onChange={(e) => toggle(c, e.target.checked)} /> Ask for {c.name}</label>
            {qs[c.id] && (
              <>
                <label className="small"><input type="checkbox" checked={!!qs[c.id].required} onChange={(e) => patch(c.id, { required: e.target.checked || undefined })} /> Required</label>
                <input className="field" aria-label="Question" placeholder={`Question (default: ${c.name})`} value={qs[c.id].label ?? ''} onChange={(e) => patch(c.id, { label: e.target.value || undefined })} />
                <input className="field" aria-label="Help text" placeholder="Help text (optional)" value={qs[c.id].help ?? ''} onChange={(e) => patch(c.id, { help: e.target.value || undefined })} />
              </>
            )}
          </div>
        ))}
        {schema.some((c) => !formable(c) && c.type !== 'button') && <p className="muted small">People, files, relations and computed properties can’t be asked in a form.</p>}
      </fieldset>
      <label className="small"><input type="checkbox" checked={signedIn} onChange={(e) => setSignedIn(e.target.checked)} /> Only people signed in to this server can answer</label>
      <div className="tpl-repeat-actions">
        <button className="btn-primary btn-small" type="submit" disabled={!ordered.length || !title.trim()}>Save</button>
        {onNewLink && <button className="btn-quiet btn-small" type="button" onClick={onNewLink}>New link (old one stops working)</button>}
        {onDelete && <button className="btn-quiet btn-small" type="button" onClick={onDelete}>Delete</button>}
        <button className="btn-quiet btn-small" type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
