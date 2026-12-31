// The recording block: record (or upload) sound inside a note, get the words, then a summary and to-dos.
// The transcript and the summary are ordinary blocks under it, so they can be edited, searched, exported
// and found in History like anything else on the page.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createReactBlockSpec } from '@blocknote/react';
import { LANGUAGES, clock, recordingConfig, transcriptBlock, type Line } from '../shared/recording';
import { api } from './api';
import { aiApi, aiStream } from './ai';
import { navigate, usePath } from './router';
import { canRecord, canRecordCall, cutOff, forget, keptSound, loadKept, startRecording, stopRecording, upload, useRecorder } from './recorder';
import { MODELS, transcribe, type ModelId, type Progress } from './transcribe';

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);

// ---------- choices, remembered on this device ----------

type Choices = { lang: string; model: ModelId; summary: boolean };
const KEY = 'oyn:recording';
function choices(): Choices {
  const mine = navigator.language.slice(0, 2).toLowerCase();
  const base: Choices = { lang: LANGUAGES.includes(mine) ? mine : 'en', model: 'quick', summary: true };
  try {
    const got = JSON.parse(localStorage.getItem(KEY) || '{}') as Partial<Choices>;
    if (got.model && !(got.model in MODELS)) delete got.model;
    return { ...base, ...got };
  } catch {
    return base;
  }
}
const names = new Intl.DisplayNames([navigator.language, 'en'], { type: 'language' });

// ---------- jobs: writing down and summarizing, kept going while you look at other pages ----------

type Job = { status: string; latest: string; error: string; stop?: AbortController; result?: { lines: Line[]; seconds: number }; summary?: string; busy: boolean };
const jobs = new Map<string, Job>();
let version = 0;
const listeners = new Set<() => void>();
const changed = () => {
  version++;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));
function setJob(key: string, j: Partial<Job>) {
  jobs.set(key, { status: '', latest: '', error: '', busy: false, ...jobs.get(key), ...j });
  changed();
}

const say = (p: Progress) =>
  p.step === 'reading' ? 'Reading the sound…' : p.step === 'loading' ? `Getting the speech-to-text model, first time only… ${p.percent}%` : `Writing it down on this device… ${p.percent}%`;

async function writeDown(key: string, sound: () => Promise<Blob>, c: Choices) {
  if (jobs.get(key)?.busy) return;
  const stop = new AbortController();
  setJob(key, { busy: true, stop, error: '', latest: '', status: 'Reading the sound…', result: undefined });
  try {
    const result = await transcribe(await sound(), { lang: c.lang, model: c.model, signal: stop.signal, onProgress: (p) => setJob(key, { status: say(p), ...(p.step === 'writing' && p.latest ? { latest: p.latest } : {}) }) });
    setJob(key, { busy: false, stop: undefined, status: '', latest: '', result });
  } catch (e) {
    setJob(key, { busy: false, stop: undefined, status: '', latest: '', error: stop.signal.aborted ? '' : (e as Error).message });
  }
}

async function summarize(key: string, pageId: string, text: string) {
  if (jobs.get(key)?.busy) return;
  const stop = new AbortController();
  setJob(key, { busy: true, stop, error: '', status: 'Claude is writing the summary…', summary: undefined });
  try {
    let md = '';
    await aiStream('/api/ai/write', { action: 'recording', text, pageId }, (l) => {
      if (l.type === 'text') md = l.replace ? l.text : md + l.text;
    }, stop.signal);
    if (!md.trim()) throw new Error('Claude sent back nothing. Try again.');
    setJob(key, { busy: false, stop: undefined, status: '', summary: md });
  } catch (e) {
    setJob(key, { busy: false, stop: undefined, status: '', error: stop.signal.aborted ? '' : `No summary: ${(e as Error).message}` });
  }
}

// ---------- the block ----------

const pageOf = new WeakMap<object, string>();
/** Recording blocks on screen, so the floating bar knows when the person can't see theirs. */
const onScreen = new Map<string, number>();

/** Any recordings this browser holds for the page whose block is gone (undone, or never saved): put them back. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function useLostRecordings(editor: any, pageId: string, canEdit: boolean) {
  pageOf.set(editor, pageId);
  const { kept, active } = useRecorder();
  useEffect(() => void loadKept(), []);
  useEffect(() => {
    if (!canEdit) return;
    const lost = [...kept.values()].filter((r) => r.pageId === pageId && active?.id !== r.id && (r.state !== 'recording' || cutOff(r)));
    if (!lost.length) return;
    // A moment for the block to be drawn (it may only just have been added).
    const t = window.setTimeout(() => {
      const here = new Set<string>();
      editor.forEachBlock((b: { props?: { rid?: string } }) => (b.props?.rid && here.add(b.props.rid), true));
      const add = lost.filter((r) => !here.has(r.id)).map((r) => ({ type: 'recording', props: { rid: r.id, seconds: Math.round(r.seconds) } }));
      if (add.length) editor.insertBlocks(add, editor.document[editor.document.length - 1], 'after');
    }, 500);
    return () => window.clearTimeout(t);
  }, [editor, pageId, canEdit, kept, active, kept.size]);
}

type P = { rid: string; url: string; name: string; seconds: number; textId: string; summarized: boolean };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function RecordingView({ block, editor }: { block: any; editor: any }) {
  const p = block.props as P;
  const pageId = pageOf.get(editor) ?? '';
  const { active, kept, errors, uploading, stopping } = useRecorder();
  useSyncExternalStore(subscribe, () => version);
  const [c, setC] = useState(choices);
  const [call, setCall] = useState(false);
  const [starting, setStarting] = useState(false);
  const [err, setErr] = useState('');
  const [ai, setAi] = useState<boolean | null>(null);
  const picked = useRef<HTMLInputElement>(null);
  const canEdit = editor.isEditable && !!pageId;
  const key = block.id as string;
  const job = jobs.get(key);
  const mine = p.rid ? kept.get(p.rid) : undefined;
  const live = active && active.id === p.rid ? active : null;
  // The block may have moved or changed since this was drawn, or be gone.
  const set = (props: Partial<P>) => editor.getBlock(key) && editor.updateBlock(key, { props } as never);
  const choose = (n: Partial<Choices>) => {
    const next = { ...choices(), ...n };
    localStorage.setItem(KEY, JSON.stringify(next));
    setC(next);
  };

  useEffect(() => {
    if (canEdit) void aiApi.settings().then((s) => setAi(s.configured)).catch(() => setAi(false));
    void loadKept();
  }, [canEdit]);
  useEffect(() => {
    if (!p.rid) return;
    onScreen.set(p.rid, (onScreen.get(p.rid) ?? 0) + 1);
    changed();
    return () => {
      onScreen.set(p.rid, (onScreen.get(p.rid) ?? 1) - 1);
      changed();
    };
  }, [p.rid]);

  // Stopped, or cut off by a crash: send it to the server, then point the page at it.
  useEffect(() => {
    if (!mine || !canEdit || p.url) return;
    if (mine.state !== 'uploaded') {
      void upload(mine.id);
      // One that looks like it's running in another tab: look again once it would count as cut off.
      const t = mine.state === 'recording' && !live ? window.setTimeout(() => void upload(mine.id), 16_000) : 0;
      return () => window.clearTimeout(t);
    }
    const id = mine.id;
    void (async () => {
      const sound = await keptSound(id).catch(() => null);
      set({ rid: '', url: mine.url, name: mine.name, seconds: Math.round(mine.seconds) });
      await forget(id);
      if (sound) void writeDown(key, async () => sound, choices());
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mine, mine?.state, live === null, canEdit, p.url]);

  // The words are ready: put them on the page, then ask Claude for the summary if that's wanted.
  useEffect(() => {
    const r = job?.result;
    if (!r || !canEdit || !editor.getBlock(key)) return;
    setJob(key, { result: undefined });
    const id = newId();
    const old = p.textId && editor.getBlock(p.textId);
    const next = r.lines.length > 0 && !p.summarized && !!ai && choices().summary;
    // Open when the words are all there is to see; folded when a summary is coming (the editor's own setting for toggles).
    if (!next) localStorage.setItem(`toggle-${id}`, 'true');
    editor.transact(() => {
      if (old) editor.removeBlocks([old]);
      editor.insertBlocks([transcriptBlock(id, r.lines, r.seconds)], key, 'after');
      set({ textId: id, seconds: Math.round(r.seconds) });
    });
    if (next) void summarize(key, pageId, r.lines.map((l) => `${clock(l.at)} ${l.text}`).join('\n'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job?.result, canEdit]);

  useEffect(() => {
    const md = job?.summary;
    if (!md || !canEdit || !editor.getBlock(key)) return;
    setJob(key, { summary: undefined });
    editor.transact(() => {
      editor.insertBlocks(editor.tryParseMarkdownToBlocks(md), key, 'after');
      set({ summarized: true });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job?.summary, canEdit]);

  const record = async () => {
    setErr('');
    setStarting(true);
    const rid = newId();
    try {
      await startRecording(rid, pageId, call && canRecordCall());
      set({ rid });
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setStarting(false);
    }
  };
  const take = async (f: File) => {
    setErr('');
    setStarting(true);
    try {
      const { url } = await api.upload(f, pageId);
      set({ url, name: f.name });
      void writeDown(key, async () => f, choices());
    } catch (e) {
      setErr(`Couldn’t upload that file: ${(e as Error).message}`);
    } finally {
      setStarting(false);
    }
  };

  const options = (
    <div className="rec-options small">
      <label>Spoken language{' '}
        <select value={c.lang} onChange={(e) => choose({ lang: e.target.value })}>
          {LANGUAGES.map((l) => <option key={l} value={l}>{names.of(l)}</option>)}
        </select>
      </label>
      <label>Transcript{' '}
        <select value={c.model} onChange={(e) => choose({ model: e.target.value as ModelId })}>
          {(Object.keys(MODELS) as ModelId[]).map((m) => <option key={m} value={m}>{MODELS[m].label}</option>)}
        </select>
      </label>
    </div>
  );
  const summaryChoice = ai ? (
    <label className="rec-check small"><input type="checkbox" checked={c.summary} onChange={(e) => choose({ summary: e.target.checked })} /> Then Claude writes a summary and to-dos from the words</label>
  ) : ai === false ? (
    <p className="muted small">Want a summary and to-dos too? <a href="/ai" onClick={(e) => { e.preventDefault(); navigate('/ai'); }}>Add your Claude key</a>.</p>
  ) : null;
  const box = (state: string, children: React.ReactNode) => (
    // Clicks and keys here are for these controls, not for the text around them.
    <div className="recording" data-state={state} contentEditable={false} onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      {children}
    </div>
  );

  if (live)
    return box('recording', <>
      <div className="rec-row">
        <span className="rec-dot" aria-hidden="true" />
        <strong role="timer" aria-label="Recording time">{clock(live.seconds)}</strong>
        <span className="rec-meter" aria-hidden="true"><span style={{ width: `${Math.round(live.level * 100)}%` }} /></span>
        <button type="button" className="btn-primary btn-small" disabled={stopping} onClick={() => void stopRecording()}>{stopping ? 'Stopping…' : 'Stop'}</button>
      </div>
      {live.quiet && <p className="bad small" role="alert">No sound for a few seconds. Check that the right microphone is on.</p>}
      <p className="muted small">{live.note || 'Saved on this device as it goes. You can open other pages while it records.'}</p>
    </>);

  if (!p.url) {
    const problem = err || (p.rid && errors.get(p.rid)) || '';
    if (p.rid && mine)
      return box('kept', <>
        <p>{uploading.has(p.rid) ? 'Uploading the recording…' : mine.state === 'recording' && !cutOff(mine) ? 'Recording in another tab of this browser.' : `Recording (${clock(mine.seconds)}), kept on this device.`}</p>
        {problem && <p className="bad small" role="alert">{problem}</p>}
        {problem && !uploading.has(p.rid) && <button type="button" className="btn-secondary btn-small" onClick={() => void upload(mine.id)}>Try again</button>}
      </>);
    if (p.rid && !problem)
      return box('elsewhere', <p className="muted small">A recording from another device. It shows up here once that device has uploaded it.</p>);
    if (!canEdit) return box('empty', <p className="muted small">Nothing recorded yet.</p>);
    return box('empty', <>
      <div className="rec-row">
        <button type="button" className="btn-primary btn-small" disabled={starting || !canRecord() || !!active} onClick={() => void record()}>{starting ? 'One moment…' : 'Record'}</button>
        <button type="button" className="btn-secondary btn-small" disabled={starting} onClick={() => picked.current?.click()}>Upload a recording</button>
        <input ref={picked} type="file" accept="audio/*,video/mp4,video/webm" hidden aria-label="Recording file" onChange={(e) => { const f = e.target.files?.[0]; if (f) void take(f); e.target.value = ''; }} />
      </div>
      {!canRecord() && <p className="small">{window.isSecureContext ? 'This browser can’t record sound. You can still upload a recording.' : 'Browsers only allow the microphone on https addresses (or on this computer itself). You can still upload a recording.'}</p>}
      {canRecordCall() && <label className="rec-check small"><input type="checkbox" checked={call} onChange={(e) => setCall(e.target.checked)} /> Also record the sound of a call (pick its tab, and share its audio)</label>}
      {summaryChoice}
      {options}
      <p className="muted small">The words are written on this device, so the sound isn’t sent to an AI service. The first time, it downloads a speech-to-text model ({MODELS[c.model].mb} MB). Ask people before you record them.</p>
      {problem && <p className="bad small" role="alert">{problem}</p>}
    </>);
  }

  const words = p.textId ? editor.getBlock(p.textId) : null;
  const again = () => void writeDown(key, async () => {
    const r = await fetch(p.url, { credentials: 'same-origin' }).catch(() => null);
    if (!r?.ok) throw new Error('Couldn’t open the recording. Check your connection and try again.');
    return r.blob();
  }, choices());
  return box('ready', <>
    <Player url={p.url} seconds={p.seconds} name={p.name} />
    {job?.busy ? (
      <div role="status">
        <p className="small">{job.status} <button type="button" className="btn-quiet btn-small" onClick={() => job.stop?.abort()}>Cancel</button></p>
        {job.latest && <p className="muted small rec-latest">{job.latest}</p>}
      </div>
    ) : canEdit ? (
      <>
        {!words && options}
        <div className="rec-row">
          {!words && <button type="button" className="btn-primary btn-small" onClick={again}>Write it down</button>}
          {words && ai && !p.summarized && <button type="button" className="btn-secondary btn-small" onClick={() => void summarize(key, pageId, editor.blocksToMarkdownLossy(words.children))}>Write summary and to-dos</button>}
        </div>
        {words && !p.summarized && ai === false && summaryChoice}
      </>
    ) : null}
    {job?.error && <p className="bad small" role="alert">{job.error}</p>}
  </>);
}

/** The browser's own player. A recording straight from a browser doesn't say how long it is until it has been read to the end. */
function Player({ url, seconds, name }: { url: string; seconds: number; name: string }) {
  return (
    <figure className="rec-player">
      <audio
        controls
        preload="metadata"
        src={url}
        aria-label={name || 'Recording'}
        onLoadedMetadata={(e) => {
          const a = e.currentTarget;
          if (a.duration !== Infinity) return;
          a.addEventListener('durationchange', () => void (a.currentTime = 0), { once: true });
          a.currentTime = 1e7;
        }}
      />
      <figcaption className="muted small">{name || 'Recording'}{seconds ? ` · ${clock(seconds)}` : ''}</figcaption>
    </figure>
  );
}

export const recording = createReactBlockSpec(recordingConfig, {
  render: ({ block, editor }) => <RecordingView block={block} editor={editor} />,
});

/** Shown at the top while recording whenever the recording's block isn't on screen. */
export function RecordingBar() {
  const { active, stopping } = useRecorder();
  useSyncExternalStore(subscribe, () => version);
  const path = usePath();
  if (!active || onScreen.get(active.id)) return null;
  const at = `/p/${active.pageId}`;
  return (
    <div className="update-banner" role="status">
      <span><span className="rec-dot" aria-hidden="true" /> Recording {clock(active.seconds)}</span>
      {path !== at && <a href={at} onClick={(e) => { e.preventDefault(); navigate(at); }}>Open its page</a>}
      <button type="button" className="btn-primary btn-small" disabled={stopping} onClick={() => { void stopRecording(); navigate(at); }}>{stopping ? 'Stopping…' : 'Stop'}</button>
    </div>
  );
}
