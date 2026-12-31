// Records sound into this browser's own storage as it goes, then uploads it. A crash, a closed tab or a
// lost connection costs at most the last couple of seconds: whatever was kept is uploaded the next time
// the page opens. The kept copy is only removed once the file is on the server and the page points to it.
// Lives outside the page's editor, so moving to another page doesn't stop a recording.
import { useSyncExternalStore } from 'react';
import { api, ApiError } from './api';

export type Rec = {
  id: string;
  pageId: string;
  mime: string;
  startedAt: number;
  seconds: number;
  state: 'recording' | 'stopped' | 'uploaded';
  /** When the last piece was kept: tells a recording running in another tab from one that was cut off. */
  beat: number;
  url: string;
  name: string;
};

const DB = 'oyn-recordings';
const PIECE_MS = 2000;
const CUT_OFF_MS = 15_000;

let dbp: Promise<IDBDatabase> | null = null;
const open = () =>
  (dbp ??= new Promise<IDBDatabase>((ok, bad) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('recs', { keyPath: 'id' });
      r.result.createObjectStore('pieces');
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => {
      dbp = null;
      bad(r.error);
    };
  }));

async function tx<T>(mode: IDBTransactionMode, fn: (recs: IDBObjectStore, pieces: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  const db = await open();
  return new Promise((ok, bad) => {
    const t = db.transaction(['recs', 'pieces'], mode);
    const r = fn(t.objectStore('recs'), t.objectStore('pieces'));
    t.oncomplete = () => ok((r ? r.result : undefined) as T);
    t.onerror = t.onabort = () => bad(t.error);
  });
}
const piecesOf = (id: string) => IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);

// ---------- what the screen shows ----------

export type Active = { id: string; pageId: string; startedAt: number; seconds: number; level: number; quiet: boolean; call: boolean; note: string };
let active: Active | null = null;
let stopping: Promise<void> | null = null;
let stopNow: (() => Promise<void>) | null = null;
/** Recordings this browser holds that aren't finished with, by id. */
let kept = new Map<string, Rec>();
const errors = new Map<string, string>();
const uploading = new Set<string>();
let version = 0;
const listeners = new Set<() => void>();
const changed = () => {
  version++;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));

export function useRecorder() {
  useSyncExternalStore(subscribe, () => version);
  return { active, kept, errors, uploading, stopping: !!stopping };
}

let loaded: Promise<void> | null = null;
/** Reads what this browser still holds. */
export const loadKept = () =>
  (loaded ??= tx<Rec[]>('readonly', (recs) => recs.getAll()).then(
    (all) => {
      for (const r of all) if (!kept.has(r.id)) kept.set(r.id, r);
      changed();
    },
    () => undefined,
  ));

export const cutOff = (r: Rec) => r.state === 'recording' && active?.id !== r.id && Date.now() - r.beat > CUT_OFF_MS;

// ---------- recording ----------

export const canRecord = () => !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';
export const canRecordCall = () => canRecord() && !!navigator.mediaDevices.getDisplayMedia && !/Android|iPhone|iPad/i.test(navigator.userAgent);

const bestType = () => ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported(t)) ?? '';

function micProblem(e: unknown): Error {
  const n = (e as Error)?.name;
  if (n === 'NotAllowedError' || n === 'SecurityError') return new Error('The microphone is blocked for this site. Allow it in your browser’s site settings (the icon next to the address), then press Record again.');
  if (n === 'NotFoundError' || n === 'OverconstrainedError') return new Error('No microphone was found. Plug one in, then press Record again.');
  if (n === 'NotReadableError') return new Error('Another app is holding the microphone. Close it, then press Record again.');
  return new Error(`Recording couldn’t start: ${(e as Error)?.message || e}`);
}

export async function startRecording(id: string, pageId: string, call: boolean): Promise<void> {
  if (active || stopping) throw new Error('Another recording is running. Stop it first.');
  const tracks: MediaStreamTrack[] = [];
  const release = () => tracks.forEach((t) => t.stop());
  let ctx: AudioContext | null = null;
  try {
    let shared: MediaStream | null = null;
    if (call) {
      // Browsers only share sound together with a picture; the picture is never recorded.
      try {
        shared = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 1 }, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      } catch (e) {
        if ((e as Error).name === 'NotAllowedError') throw new Error('Nothing was picked to share, so the recording didn’t start. Press Record and pick the call, or untick the call’s sound.');
        throw e;
      }
      tracks.push(...shared.getTracks());
      if (!shared.getAudioTracks().length) throw new Error('The call’s sound wasn’t shared. Press Record again, pick the call’s tab, and turn on “Also share tab audio”.');
    }
    const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }).catch((e) => {
      throw micProblem(e);
    });
    tracks.push(...mic.getTracks());

    ctx = new AudioContext();
    await ctx.resume();
    const meter = ctx.createAnalyser();
    meter.fftSize = 1024;
    const out = ctx.createMediaStreamDestination();
    out.channelCount = 1;
    for (const s of shared ? [mic, new MediaStream(shared.getAudioTracks())] : [mic]) {
      const src = ctx.createMediaStreamSource(s);
      src.connect(out);
      src.connect(meter);
    }

    const type = bestType();
    // The mic alone is recorded straight from the browser; two sounds have to be mixed first.
    const recorder = new MediaRecorder(shared ? out.stream : mic, { ...(type ? { mimeType: type } : {}), audioBitsPerSecond: 48_000 });
    const rec: Rec = { id, pageId, mime: recorder.mimeType || type || 'audio/webm', startedAt: Date.now(), seconds: 0, state: 'recording', beat: Date.now(), url: '', name: '' };
    await tx('readwrite', (recs) => void recs.put(rec));
    kept.set(id, rec);
    active = { id, pageId, startedAt: rec.startedAt, seconds: 0, level: 0, quiet: false, call: !!shared, note: '' };

    let n = 0;
    let last: Promise<unknown> = Promise.resolve();
    recorder.ondataavailable = (e) => {
      if (!e.data.size) return;
      const at = n++;
      const seconds = (Date.now() - rec.startedAt) / 1000;
      last = last.then(async () => {
        const bytes = await e.data.arrayBuffer();
        Object.assign(rec, { seconds, beat: Date.now() });
        await tx('readwrite', (recs, pieces) => {
          pieces.put(bytes, [id, at]);
          recs.put(rec);
        });
      }).catch(() => {
        // Full or refused storage: stop here with what is safe, and say so, instead of losing more.
        errors.set(id, 'This device ran out of room for the recording, so it stopped. Everything up to then was kept.');
        void stopRecording();
      });
    };

    const wave = new Float32Array(meter.fftSize);
    let heardAt = Date.now();
    const tick = window.setInterval(() => {
      if (!active) return;
      meter.getFloatTimeDomainData(wave);
      let peak = 0;
      for (const v of wave) peak = Math.max(peak, Math.abs(v));
      if (peak > 0.01) heardAt = Date.now();
      active = { ...active, seconds: (Date.now() - rec.startedAt) / 1000, level: Math.min(1, peak * 2), quiet: Date.now() - heardAt > 8000 };
      changed();
    }, 200);

    // Phones stop recording when the screen locks, so keep it on.
    let awake: { release(): Promise<void> } | null = null;
    const stayAwake = () => {
      if (document.visibilityState === 'visible') void (navigator as any).wakeLock?.request('screen').then((w: typeof awake) => (awake = w)).catch(() => undefined);
    };
    stayAwake();
    document.addEventListener('visibilitychange', stayAwake);
    const guard = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', guard);

    const ended = new Promise<void>((ok) => (recorder.onstop = () => ok()));
    const audio = ctx;
    stopNow = async () => {
      if (recorder.state !== 'inactive') recorder.stop();
      await ended;
      await last;
      window.clearInterval(tick);
      document.removeEventListener('visibilitychange', stayAwake);
      window.removeEventListener('beforeunload', guard);
      void awake?.release().catch(() => undefined);
      release();
      void audio.close();
    };
    mic.getAudioTracks()[0].onended = () => {
      errors.set(id, 'The microphone was disconnected, so the recording stopped. Everything up to then was kept.');
      void stopRecording();
    };
    recorder.onerror = () => void stopRecording();
    shared?.getAudioTracks()[0].addEventListener('ended', () => {
      if (active?.id === id) {
        active = { ...active, note: 'The call’s sound stopped being shared. Your microphone is still recording.' };
        changed();
      }
    });
    recorder.start(PIECE_MS);
    changed();
  } catch (e) {
    release();
    void ctx?.close();
    if (active?.id === id) active = null;
    changed();
    throw e;
  }
}

/** Stops, keeps the last piece, then uploads. */
export function stopRecording(): Promise<void> {
  if (stopping) return stopping;
  const stop = stopNow;
  const id = active?.id;
  if (!stop || !id) return Promise.resolve();
  stopNow = null;
  stopping = (async () => {
    changed();
    await stop();
    active = null;
    const rec = kept.get(id)!;
    rec.state = 'stopped';
    await tx('readwrite', (recs) => void recs.put(rec)).catch(() => undefined);
  })().finally(() => {
    stopping = null;
    changed();
    void upload(id);
  });
  return stopping;
}

// ---------- getting it to the server ----------

/** The kept sound as one file. */
export async function keptSound(id: string): Promise<Blob | null> {
  const rec = kept.get(id);
  const pieces = await tx<ArrayBuffer[]>('readonly', (_r, p) => p.getAll(piecesOf(id)));
  return rec && pieces.length ? new Blob(pieces, { type: rec.mime }) : null;
}

const two = (n: number) => String(n).padStart(2, '0');
function fileName(rec: Rec) {
  const d = new Date(rec.startedAt);
  const ext = rec.mime.includes('mp4') ? 'm4a' : rec.mime.includes('ogg') ? 'ogg' : 'webm';
  return `Recording ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}.${ext}`;
}

export async function upload(id: string): Promise<void> {
  const rec = kept.get(id);
  if (!rec || rec.state === 'uploaded' || active?.id === id || uploading.has(id)) return;
  if (rec.state === 'recording' && !cutOff(rec)) return;
  uploading.add(id);
  changed();
  try {
    const sound = await keptSound(id);
    if (!sound) {
      await forget(id);
      throw new Error('Nothing was recorded. Press Record to try again.');
    }
    const name = fileName(rec);
    const { url } = await api.upload(new File([sound], name, { type: rec.mime.split(';')[0] }), rec.pageId);
    Object.assign(rec, { state: 'uploaded', url, name });
    await tx('readwrite', (recs) => void recs.put(rec));
    if (errors.get(id)?.startsWith('Not uploaded')) errors.delete(id);
  } catch (e) {
    const offline = !navigator.onLine || (e as ApiError).status === 0 || e instanceof TypeError;
    errors.set(id, !kept.has(id) ? (e as Error).message : `Not uploaded yet${offline ? ': no connection' : `: ${(e as Error).message}`}. The recording is safe on this device.`);
  } finally {
    uploading.delete(id);
    changed();
  }
}

/** The page now points to the uploaded file: this browser's copy can go. */
export async function forget(id: string) {
  await tx('readwrite', (recs, pieces) => {
    recs.delete(id);
    pieces.delete(piecesOf(id));
  });
  kept.delete(id);
  changed();
}

window.addEventListener('online', () => kept.forEach((r) => void upload(r.id)));

/** Signing out: removes this browser's recordings store, unless it holds one its page doesn't point to yet. Returns how many stay. */
export async function forgetRecordings(): Promise<number> {
  await stopRecording();
  const left = await tx<number>('readonly', (recs) => recs.count()).catch(() => 0);
  if (left) return left;
  await dbp?.then((db) => db.close(), () => undefined);
  dbp = null;
  loaded = null;
  await new Promise<void>((ok) => {
    const r = indexedDB.deleteDatabase(DB);
    r.onsuccess = r.onerror = r.onblocked = () => ok();
  });
  return 0;
}
