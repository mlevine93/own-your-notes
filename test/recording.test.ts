import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { splitSpeech, cleanText, clock, transcriptBlock } from '../src/shared/recording.js';
import { writeRequest } from '../src/shared/ai.js';
import { blocksToMarkdown } from '../src/server/convert.js';
import { byteRange } from '../src/server/files.js';
import { fileUrls } from '../src/web/swlogic';
import { createApp } from '../src/server/app.js';

const RATE = 16_000;
/** Sound made of [seconds, loudness] stretches. */
function sound(...parts: [number, number][]) {
  const out = new Float32Array(Math.round(parts.reduce((n, [s]) => n + s, 0) * RATE));
  let at = 0;
  for (const [s, loud] of parts) for (const end = at + Math.round(s * RATE); at < end && at < out.length; at++) out[at] = Math.sin(at / 9) * loud;
  return out;
}
const secs = (ps: { start: number; end: number }[]) => ps.map((p) => [p.start / RATE, p.end / RATE]);

describe('cutting a recording into pieces', () => {
  it('leaves silence out and keeps everything said', () => {
    expect(splitSpeech(sound([60, 0]), RATE)).toEqual([]);
    expect(splitSpeech(new Float32Array(0), RATE)).toEqual([]);
    const [[a, b], ...rest] = secs(splitSpeech(sound([10, 0], [5, 0.2]), RATE));
    expect(rest).toEqual([]);
    expect(a).toBeGreaterThan(9);
    expect(a).toBeLessThanOrEqual(10);
    expect(b).toBe(15);
  });
  it('cuts long talk in the pause, never over 28 seconds, with no gap or overlap', () => {
    const ps = secs(splitSpeech(sound([20, 0.2], [0.6, 0], [50, 0.2]), RATE));
    expect(ps[0][1]).toBeGreaterThan(20);
    expect(ps[0][1]).toBeLessThan(20.6);
    for (const [s, e] of ps) expect(e - s).toBeLessThanOrEqual(28.01);
    for (let i = 1; i < ps.length; i++) {
      expect(ps[i][0]).toBeGreaterThanOrEqual(ps[i - 1][1]);
      expect(ps[i][0] - ps[i - 1][1]).toBeLessThan(0.6);
    }
    expect(ps[ps.length - 1][1]).toBeCloseTo(70.6, 1);
  });
  it('hears steady talk with no pauses at all, and quiet talk over a hum', () => {
    expect(splitSpeech(sound([40, 0.1]), RATE).length).toBe(2);
    expect(splitSpeech(sound([5, 0.001], [5, 0.03], [5, 0.001]), RATE).length).toBe(1);
    // A click is not speech.
    expect(splitSpeech(sound([5, 0], [0.05, 0.5], [5, 0]), RATE)).toEqual([]);
  });
});

it('stuck, repeated words are kept once; normal repeats stay', () => {
  expect(cleanText('Thanks. I will call. I will call. I will call. I will call. I will call.')).toBe('Thanks. I will call.');
  expect(cleanText(' No, no, no. That is fine. [BLANK_AUDIO] ')).toBe('No, no, no. That is fine.');
  expect(clock(75)).toBe('1:15');
  expect(clock(3675)).toBe('1:01:15');
});

it('the Markdown copy has the sound file, the times and the words', async () => {
  const md = await blocksToMarkdown([
    { type: 'recording', props: { url: '/files/1/a.webm', name: 'a.webm', seconds: 65 }, children: [] },
    transcriptBlock('t1', [{ at: 0, text: 'Hello there.' }, { at: 27.4, text: 'The rent is due.' }], 65),
  ] as never);
  expect(md).toContain('[Recording (1:05)](/files/1/a.webm)');
  expect(md).toContain('Transcript (1:05)');
  expect(md).toMatch(/\*\*0:27\*\* The rent is due\./);
});

it('Claude gets the transcript marked as text to work on, and recordings aren’t copied to every device', () => {
  const r = writeRequest({ action: 'recording', text: '0:00 Hello' }, 'Call');
  expect(r).toContain('<text>\n0:00 Hello\n</text>');
  expect(r).toContain('## To-dos');
  expect(fileUrls({ content: [{ type: 'recording', props: { url: '/files/1/a.webm' } }, { type: 'image', props: { url: '/files/2/b.png' } }] })).toEqual(['/files/2/b.png']);
});

describe('parts of a file, for players', () => {
  it('reads Range headers', () => {
    expect(byteRange(undefined, 100)).toBeNull();
    expect(byteRange('bytes=0-', 100)).toEqual({ start: 0, end: 99 });
    expect(byteRange('bytes=10-19', 100)).toEqual({ start: 10, end: 19 });
    expect(byteRange('bytes=90-500', 100)).toEqual({ start: 90, end: 99 });
    expect(byteRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 });
    expect(byteRange('bytes=100-', 100)).toBe('bad');
    expect(byteRange('bytes=0-1,5-6', 100)).toBeNull();
  });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-rec-'));
  const made = createApp({ dataDir: dir });
  afterAll(async () => {
    await made.close?.();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  it('sends just the part asked for', async () => {
    const fd = new FormData();
    fd.append('file', new File(['0123456789'], 'a.webm', { type: 'audio/webm' }));
    const { url } = (await (await made.app.request('/api/files', { method: 'POST', body: fd })).json()) as { url: string };
    const part = await made.app.request(url, { headers: { Range: 'bytes=2-4' } });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe('bytes 2-4/10');
    expect(part.headers.get('content-length')).toBe('3');
    expect(await part.text()).toBe('234');
    expect((await made.app.request(url, { headers: { Range: 'bytes=10-' } })).status).toBe(416);
    const all = await made.app.request(url);
    expect(all.status).toBe(200);
    expect(await all.text()).toBe('0123456789');
  });
});
