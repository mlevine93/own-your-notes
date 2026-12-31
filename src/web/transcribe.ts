// Turns a recording into words on this device. Long recordings are cut into pieces of under 30 seconds
// and shared between a few background workers, because each one can only use a single processor core.
import { splitSpeech, type Line } from '../shared/recording';

export type ToWorker = { type: 'load'; model: string; revision: string } | { type: 'run'; i: number; pcm: Float32Array; lang: string };
export type FromWorker =
  | { type: 'loading'; bytes: number }
  | { type: 'ready' }
  | { type: 'text'; i: number; text: string }
  | { type: 'failed'; stage: 'load' | 'run'; error: string };

// Pinned to one version, so what people run is what was tested.
export const MODELS = {
  quick: { label: 'Quicker', mb: 80, model: 'onnx-community/whisper-base', revision: '27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c' },
  best: { label: 'More accurate, slower', mb: 250, model: 'onnx-community/whisper-small', revision: '36050c46d777d46dc4b5f43f6d90574fc38f8732' },
} as const;
export type ModelId = keyof typeof MODELS;

const RATE = 16_000;

/** The sound as the model wants it: one channel, 16,000 samples a second. */
async function decode(sound: Blob): Promise<Float32Array> {
  const ctx = new OfflineAudioContext(1, 1, RATE);
  let audio: AudioBuffer;
  try {
    audio = await ctx.decodeAudioData(await sound.arrayBuffer());
  } catch {
    throw new Error('This browser can’t read that file’s sound. Try an .mp3, .m4a, .wav or .webm file.');
  }
  const pcm = audio.getChannelData(0);
  if (audio.numberOfChannels > 1) {
    const other = audio.getChannelData(1);
    for (let i = 0; i < pcm.length; i++) pcm[i] = (pcm[i] + other[i]) / 2;
  }
  return pcm;
}

export type Progress = { step: 'reading' } | { step: 'loading'; percent: number } | { step: 'writing'; percent: number; latest: string };

export async function transcribe(sound: Blob, opts: { lang: string; model: ModelId; onProgress: (p: Progress) => void; signal: AbortSignal }): Promise<{ lines: Line[]; seconds: number }> {
  opts.onProgress({ step: 'reading' });
  const pcm = await decode(sound);
  const pieces = splitSpeech(pcm, RATE);
  const seconds = pcm.length / RATE;
  if (!pieces.length) return { lines: [], seconds };
  opts.signal.throwIfAborted();

  const { model, revision, mb } = MODELS[opts.model];
  const small = /Android|iPhone|iPad/i.test(navigator.userAgent);
  // Without the browser's cache (plain http), every worker would download the model again.
  const most = small || typeof caches === 'undefined' ? 1 : Math.max(1, Math.min(3, Math.floor((navigator.hardwareConcurrency || 2) / 2)));
  const count = Math.min(most, Math.ceil(pieces.length / 2));
  const texts: string[] = new Array(pieces.length);
  let next = 0;
  let done = 0;
  const workers: Worker[] = [];
  let abort = () => {};
  try {
    await new Promise<void>((ok, bad) => {
      abort = () => bad(new DOMException('Stopped', 'AbortError'));
      opts.signal.addEventListener('abort', abort);
      const add = () => {
        const w = new Worker(new URL('./transcribe.worker.ts', import.meta.url), { type: 'module' });
        const first = workers.push(w) === 1;
        const give = () => {
          if (next >= pieces.length) return;
          const i = next++;
          const part = pcm.slice(pieces[i].start, pieces[i].end);
          w.postMessage({ type: 'run', i, pcm: part, lang: opts.lang } satisfies ToWorker, [part.buffer]);
        };
        w.onerror = () => bad(new Error('The speech-to-text helper couldn’t start in this browser.'));
        w.onmessage = (e: MessageEvent<FromWorker>) => {
          const m = e.data;
          if (m.type === 'loading' && first) opts.onProgress({ step: 'loading', percent: Math.min(99, Math.round(m.bytes / (mb * 10_000))) });
          else if (m.type === 'ready') {
            // The first worker downloads the model; the others then read it from the browser's cache.
            if (first) {
              opts.onProgress({ step: 'writing', percent: 0, latest: '' });
              while (workers.length < count) add();
            }
            give();
          } else if (m.type === 'text') {
            texts[m.i] = m.text;
            opts.onProgress({ step: 'writing', percent: Math.round((++done / pieces.length) * 100), latest: m.text });
            if (done === pieces.length) ok();
            else give();
          } else if (m.type === 'failed')
            bad(new Error(m.stage === 'load' ? 'The speech-to-text model couldn’t be downloaded (from huggingface.co). Check your connection and try again.' : `Writing it down stopped: ${m.error}`));
        };
        w.postMessage({ type: 'load', model, revision } satisfies ToWorker);
      };
      add();
    });
  } finally {
    opts.signal.removeEventListener('abort', abort);
    workers.forEach((w) => w.terminate());
  }
  return { lines: pieces.map((p, i) => ({ at: p.start / RATE, text: texts[i] })).filter((l) => l.text), seconds };
}
