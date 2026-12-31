// Recordings: a block that records sound (or takes an uploaded recording), and the rules for turning it
// into words. Shared by the browser, the server (Markdown copy, search) and the tests: no Node or DOM here.

export const recordingConfig = {
  type: 'recording',
  propSchema: {
    // The recording as this browser knows it while it isn't on the server yet (src/web/recorder.ts).
    rid: { default: '' },
    url: { default: '' },
    name: { default: '' },
    seconds: { default: 0 },
    // The toggle block that holds the transcript. Empty: not written down yet.
    textId: { default: '' },
    summarized: { default: false },
  },
  content: 'none',
} as const;

/** 75 -> "1:15", 3675 -> "1:01:15" */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const two = (n: number) => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600);
  return h ? `${h}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
}

// ---------- cutting the sound into pieces ----------
// The speech model hears at most 30 seconds at a time. Pieces are cut at the quietest moment, so a word
// is not cut in half, and silent stretches are left out: the model makes words up when it hears nothing.

export type Piece = { start: number; end: number }; // sample positions
const FRAME_S = 0.03;
const MAX_S = 28;
const MIN_CUT_S = 14;

export function splitSpeech(pcm: Float32Array, rate: number): Piece[] {
  const size = Math.round(rate * FRAME_S);
  const n = Math.ceil(pcm.length / size);
  const loud = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const to = Math.min(pcm.length, (i + 1) * size);
    let sum = 0;
    for (let j = i * size; j < to; j++) sum += pcm[j] * pcm[j];
    loud[i] = Math.sqrt(sum / (to - i * size));
  }
  // Louder than the room's own hum counts as speech. The limits keep steady talking from being taken for hum.
  const hum = n ? Float32Array.from(loud).sort()[Math.floor(n * 0.1)] : 0;
  const speech = Math.min(0.006, Math.max(0.0015, hum * 2.5));
  const max = Math.round(MAX_S / FRAME_S);
  const min = Math.round(MIN_CUT_S / FRAME_S);
  const pad = Math.round(0.3 / FRAME_S);
  const out: Piece[] = [];
  let at = 0;
  while (at < n) {
    while (at < n && loud[at] < speech) at++;
    if (at >= n) break;
    const from = Math.max(out.length ? Math.ceil(out[out.length - 1].end / size) : 0, at - pad);
    let to = Math.min(n, from + max);
    if (to < n) {
      // The quietest third of a second between 14 and 28 seconds in.
      const w = 10;
      let sum = 0;
      let best = Infinity;
      let cut = to;
      for (let i = from + min; i < to; i++) {
        sum += loud[i];
        if (i >= from + min + w) sum -= loud[i - w];
        if (i >= from + min + w - 1 && sum < best) {
          best = sum;
          cut = i - (w >> 1);
        }
      }
      to = cut;
    }
    let heard = 0;
    for (let i = from; i < to; i++) if (loud[i] >= speech) heard++;
    // A click or a cough shorter than a fifth of a second isn't speech.
    if (heard * FRAME_S >= 0.2) out.push({ start: from * size, end: Math.min(pcm.length, to * size) });
    at = to;
  }
  return out;
}

/** The model sometimes gets stuck and repeats itself: keep one copy. "[BLANK_AUDIO]"-style notes go too. */
export function cleanText(text: string): string {
  return text
    .replace(/\[[A-Z_ ]+\]/g, ' ')
    .replace(/(\S.{1,79}?)(?:[\s,.!?]*\1){3,}/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export type Line = { at: number; text: string };

const text = (t: string, styles: Record<string, unknown> = {}) => ({ type: 'text', text: t, styles });

/** The transcript as ordinary blocks: a toggle with one paragraph per piece, each starting with its time. */
export function transcriptBlock(id: string, lines: Line[], seconds: number) {
  return {
    id,
    type: 'toggleListItem',
    content: [text(`Transcript (${clock(seconds)})`, { bold: true })],
    children: lines.length
      ? lines.map((l) => ({ type: 'paragraph', content: [text(clock(l.at), { bold: true }), text(` ${l.text}`)] }))
      : [{ type: 'paragraph', content: [text('No speech was heard in this recording.')] }],
  };
}

/** Languages offered for recordings (the ones the speech model is best at), by code. */
export const LANGUAGES = ['en', 'es', 'fr', 'de', 'it', 'pt', 'nl', 'pl', 'ru', 'uk', 'tr', 'sv', 'da', 'no', 'fi', 'cs', 'el', 'ro', 'hu', 'ar', 'he', 'hi', 'id', 'vi', 'th', 'ja', 'ko', 'zh'];
