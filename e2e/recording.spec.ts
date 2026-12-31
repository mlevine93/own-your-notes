// Recording inside a note. Chrome's fake microphone (a beep every second) stands in for a person, and a
// small stand-in for the speech-to-text worker answers right away, so nothing is downloaded. The real
// model is checked by scripts/transcribe-check.mjs.
import { test, expect, type Page } from '@playwright/test';

test.use({
  // Requests made through the service worker can't be answered by the test.
  serviceWorkers: 'block',
  launchOptions: { executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
});

const WORKER = `self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'load') { self.postMessage({ type: 'loading', bytes: 4e7 }); self.postMessage({ type: 'ready' }); }
  else self.postMessage({ type: 'text', i: m.i, text: 'The rent roll in ' + m.lang + ' is ' + (m.pcm.length > 8000 ? 'long enough.' : 'too short.') });
};`;
const editor = (page: Page) => page.locator('.doc .bn-editor:not(.synced .bn-editor)');
const block = (page: Page) => page.locator('.recording');
const stop = (page: Page) => page.getByRole('button', { name: 'Stop', exact: true });
const markdown = async (page: Page, id: string) => (await page.request.get(`/api/pages/${id}/markdown`)).text();

async function newRecording(page: Page, title: string) {
  await page.route('**/assets/transcribe.worker*', (r) => r.fulfill({ contentType: 'text/javascript', body: WORKER }));
  const p = (await (await page.request.post('/api/pages', { data: { title, content: [] } })).json()) as { id: string };
  await page.goto(`/p/${p.id}`);
  await editor(page).click();
  await page.keyboard.type('/record');
  await page.getByRole('option', { name: /^Recording/ }).click();
  await expect(block(page).getByRole('button', { name: 'Record', exact: true })).toBeVisible();
  return p.id;
}
async function record(page: Page, ms = 2500) {
  await block(page).getByRole('button', { name: 'Record', exact: true }).click();
  await expect(block(page).getByRole('timer')).toBeVisible();
  await page.waitForTimeout(ms);
}

test('record, stop, and the words, the summary and the to-dos are on the page', async ({ page }) => {
  const had = ((await (await page.request.get('/api/ai/settings')).json()) as { configured: boolean }).configured;
  if (!had) await page.request.put('/api/ai/settings', { data: { apiKey: 'sk-ant-api03-e2e-test-key-0000000000000wxyz' } });
  try {
    const id = await newRecording(page, 'Rent call');
    await block(page).getByLabel('Spoken language').selectOption('es');
    await record(page);
    await stop(page).click();
    await expect(editor(page).getByText(/^Transcript \(0:0\d\)$/)).toBeVisible();
    await expect(editor(page).getByText('Ana sends the rent roll by Friday')).toBeVisible();
    await expect(editor(page).getByRole('heading', { name: 'Summary' })).toBeVisible();
    // The sound plays back, and the player knows how long it is.
    await expect.poll(() => block(page).locator('audio').evaluate((a: HTMLAudioElement) => a.duration)).toBeGreaterThan(1.5);
    // On the server: a to-do that can be ticked, the words with their time, and the file.
    await expect.poll(() => markdown(page, id)).toMatch(/\[Recording \(0:0\d\)\]\(\/files\/[\s\S]*## Summary[\s\S]*\[ \] Ana sends[\s\S]*\*\*0:00\*\* The rent roll in es is long enough\./);
    // Nothing left waiting in this browser, and it all survives a reload.
    await page.reload();
    await expect(block(page)).toHaveCount(1);
    await expect(block(page).locator('audio')).toBeVisible();
    await expect(block(page).getByRole('button', { name: 'Write it down' })).toHaveCount(0);
  } finally {
    if (!had) await page.request.put('/api/ai/settings', { data: { apiKey: null } });
  }
});

test('a tab that dies while recording loses nothing: the sound is saved when the page opens again', async ({ page, context }) => {
  const id = await newRecording(page, 'Crash call');
  await record(page, 5000);
  await expect.poll(() => markdown(page, id)).toContain('Recording (not uploaded yet)');
  await page.close(); // no warning, no goodbye: like a crash
  const again = await context.newPage();
  await again.route('**/assets/transcribe.worker*', (r) => r.fulfill({ contentType: 'text/javascript', body: WORKER }));
  await again.goto(`/p/${id}`);
  await expect(block(again)).toBeVisible();
  await expect(block(again).locator('audio')).toBeVisible({ timeout: 25_000 });
  await expect(editor(again).getByText(/^Transcript \(0:0[3-6]\)$/)).toBeVisible();
});

test('it keeps recording on another page, and the bar brings you back', async ({ page }) => {
  const id = await newRecording(page, 'Walk around');
  await record(page, 1000);
  await expect(page.locator('.update-banner')).toHaveCount(0);
  await page.getByRole('button', { name: 'Ask your notes' }).click();
  const bar = page.locator('.update-banner', { hasText: 'Recording 0:0' });
  await expect(bar).toBeVisible();
  await page.waitForTimeout(1500);
  await bar.getByRole('button', { name: 'Stop' }).click();
  await expect(page).toHaveURL(new RegExp(`/p/${id}$`));
  await expect(editor(page).getByText(/^Transcript \(/)).toBeVisible();
});

test('no connection when it stops: kept on the device, then uploaded', async ({ page }) => {
  await newRecording(page, 'Offline call');
  await page.route('**/api/files', (r) => r.abort());
  await record(page);
  await stop(page).click();
  await expect(block(page).getByRole('alert')).toContainText('The recording is safe on this device.');
  await page.unroute('**/api/files');
  await block(page).getByRole('button', { name: 'Try again' }).click();
  await expect(editor(page).getByText(/^Transcript \(/)).toBeVisible();
});

test('a recording whose block was deleted comes back instead of vanishing', async ({ page }) => {
  const id = await newRecording(page, 'Deleted block');
  await record(page);
  await editor(page).locator('p').last().click();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
  await expect(block(page)).toHaveCount(0);
  await page.locator('.update-banner').getByRole('button', { name: 'Stop' }).click();
  await expect(block(page).locator('audio')).toBeVisible();
  await expect.poll(() => markdown(page, id)).toContain('/files/');
});

test('upload a recording; writing it down can be tried again after a problem', async ({ page }) => {
  // One second of a tone, as a .wav file.
  const n = 16_000;
  const wav = Buffer.alloc(44 + n * 2);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + n * 2, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(n, 24); wav.writeUInt32LE(n * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) wav.writeInt16LE(Math.round(Math.sin(i / 8) * 9000), 44 + i * 2);
  await newRecording(page, 'Uploaded call');
  await page.unroute('**/assets/transcribe.worker*');
  await page.route('**/assets/transcribe.worker*', (r) => r.fulfill({ contentType: 'text/javascript', body: `self.onmessage = () => self.postMessage({ type: 'failed', stage: 'load', error: 'x' })` }));
  await block(page).getByLabel('Recording file').setInputFiles({ name: 'walkthrough.wav', mimeType: 'audio/wav', buffer: wav });
  await expect(block(page).getByRole('alert')).toContainText('couldn’t be downloaded');
  await expect(block(page)).toContainText('walkthrough.wav');
  await page.unroute('**/assets/transcribe.worker*');
  await page.route('**/assets/transcribe.worker*', (r) => r.fulfill({ contentType: 'text/javascript', body: WORKER }));
  await block(page).getByRole('button', { name: 'Write it down' }).click();
  await expect(editor(page).getByText('Transcript (0:01)')).toBeVisible();
  // With no summary coming, the words are open to read.
  await expect(editor(page).getByText(/The rent roll in en/)).toBeVisible();
});

test('a blocked microphone says what to do', async ({ page }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('no', 'NotAllowedError'));
  });
  await newRecording(page, 'Blocked mic');
  await block(page).getByRole('button', { name: 'Record', exact: true }).click();
  await expect(block(page).getByRole('alert')).toContainText('The microphone is blocked for this site.');
  await expect(block(page).getByRole('button', { name: 'Record', exact: true })).toBeEnabled();
});

test('a call’s sound is mixed in with the microphone, and a share without sound is refused', async ({ page }) => {
  // The browser's own "pick a tab" window can't be driven here, so the test hands over the tab's sound: a silent
  // microphone and a loud call, which only gives a transcript if the call is really in the recording.
  await page.addInitScript(() => {
    const tone = (gain: number) => {
      const ctx = new AudioContext();
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      g.gain.value = gain;
      const out = ctx.createMediaStreamDestination();
      osc.connect(g).connect(out);
      osc.start();
      return out.stream;
    };
    const picture = () => document.createElement('canvas').getContext('2d')!.canvas.captureStream(1);
    let tries = 0;
    navigator.mediaDevices.getUserMedia = async () => tone(0);
    navigator.mediaDevices.getDisplayMedia = async () => (tries++ ? new MediaStream([...picture().getTracks(), ...tone(0.3).getTracks()]) : picture());
  });
  await newRecording(page, 'Zoom call');
  await block(page).getByLabel(/Also record the sound of a call/).check();
  await block(page).getByRole('button', { name: 'Record', exact: true }).click();
  await expect(block(page).getByRole('alert')).toContainText('The call’s sound wasn’t shared.');
  await record(page);
  await stop(page).click();
  await expect(editor(page).getByText(/The rent roll in en is long enough/)).toBeVisible();
});
