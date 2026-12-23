// Installs the Windows app on a clean machine and uses it like a person would, through the real window:
// install, first run, write a page, close, reopen, install again on top, uninstall. Notes must survive all of it.
// Made for the "Desktop apps" workflow. It installs and uninstalls the app, so don't run it on your own computer.
// Usage: PW=<folder with playwright-core> node smoke-windows.mjs <installer-dir> <shots-dir>
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

if (!process.env.CI) throw new Error('This installs and uninstalls the app. Run it from the Desktop apps workflow.');
const { chromium } = createRequire(path.join(process.env.PW, 'x.js'))('playwright-core');
const [from, shots] = process.argv.slice(2);
fs.mkdirSync(shots, { recursive: true });
const installer = path.resolve(fs.readdirSync(from, { recursive: true }).map((f) => path.join(from, String(f))).find((f) => f.endsWith('.exe')));
const app = path.join(process.env.LOCALAPPDATA, 'Own Your Notes');
const exe = path.join(app, 'own-your-notes.exe');
const data = path.join(process.env.APPDATA, 'Own Your Notes');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (cond, what) => { console.log(cond ? 'ok  ' : 'FAIL', what); if (!cond) process.exitCode = 1; return cond; };
const until = async (what, fn, ms = 60_000) => {
  const start = Date.now();
  while (Date.now() - start < ms) { if (await fn()) return ok(true, `${what} (${((Date.now() - start) / 1000).toFixed(1)}s)`); await sleep(250); }
  screen('timed-out.png');
  console.log(ps(`Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'own-your|webview' } | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }; Get-Content '${path.join(data, 'logs', 'desktop-server.log')}' -Tail 20 -ErrorAction SilentlyContinue`).stdout);
  throw new Error(`timed out: ${what}`);
};
const ps = (script) => spawnSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8' });
const screen = (name) => {
  const r = ps(`Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object Drawing.Bitmap $b.Width,$b.Height; [Drawing.Graphics]::FromImage($i).CopyFromScreen(0,0,0,0,$i.Size); $i.Save('${path.resolve(shots, name)}')`);
  if (r.status) console.log('no screenshot', name, r.stderr.slice(0, 200));
};
const running = () => /own-your-notes/i.test(execFileSync('tasklist', { encoding: 'utf8' }));

// WebView2 ignores the environment variable when the app runs as administrator, as it does on GitHub's machines.
// The policy key works there too.
ps(`New-Item 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments' -Force | New-ItemProperty -Name 'own-your-notes.exe' -Value '--remote-debugging-port=9333' -Force`);
async function open() {
  spawn(exe, { detached: true, stdio: 'ignore', env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=9333' } }).unref();
  let browser;
  await until('app window opens', async () => { try { browser = await chromium.connectOverCDP('http://127.0.0.1:9333'); return browser.contexts()[0].pages().length > 0; } catch { return false; } });
  const find = () => browser.contexts()[0].pages().find((p) => !p.url().endsWith('/quick'));
  return { browser, page: find() };
}
// Closing the window the way the X does, so the app gets to save.
async function close(browser) {
  const r = ps(`(Get-Process own-your-notes).CloseMainWindow()`);
  console.log('close:', r.stdout.trim());
  await browser.close().catch(() => {});
  await until('app and its server are gone after closing', async () => !running(), 40_000);
}
const markdown = () => {
  try { return fs.readFileSync(path.join(data, 'markdown', 'Trip to Maine.md'), 'utf8'); } catch { return ''; }
};

const sig = ps(`(Get-AuthenticodeSignature '${installer}').Status`).stdout.trim();
console.log(`installer ${path.basename(installer)}, ${(fs.statSync(installer).size / 1e6).toFixed(1)} MB, signature: ${sig}, machine: ${process.env.PROCESSOR_ARCHITECTURE}`);

// What someone who downloaded it sees when they double-click. A browser marks the file as coming from the internet.
fs.writeFileSync(`${installer}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://github.com/\r\n');
spawn('explorer.exe', [installer], { detached: true, stdio: 'ignore' }).unref();
await sleep(12_000);
screen('1-double-click.png');
console.log(ps(`Get-Process | Where-Object MainWindowTitle | ForEach-Object { $_.ProcessName + ' | ' + $_.MainWindowTitle }`).stdout);
ps(`Get-Process smartscreen,'${path.basename(installer, '.exe')}' -ErrorAction SilentlyContinue | Stop-Process -Force`);
fs.rmSync(`${installer}:Zone.Identifier`, { force: true });
await sleep(1000);

const install = (label) => { const t = Date.now(); const r = spawnSync(installer, ['/S'], { stdio: 'inherit' }); ok(r.status === 0 && fs.existsSync(exe), `${label} (${((Date.now() - t) / 1000).toFixed(1)}s)`); };
install('installs with no admin rights prompt');
ok(ps(`Test-Path "$env:APPDATA\\Microsoft\\Windows\\Start Menu\\Programs\\Own Your Notes.lnk"`).stdout.includes('True') || ps(`(Get-ChildItem "$env:APPDATA\\Microsoft\\Windows\\Start Menu\\Programs" -Recurse -Filter 'Own Your Notes.lnk').Count`).stdout.trim() === '1', 'is in the Start menu');

let { browser, page } = await open();
try {
  await page.getByRole('button', { name: 'Keep notes on this computer' }).waitFor();
  await sleep(1500);
  screen('2-first-run.png');
  await page.getByRole('button', { name: 'Keep notes on this computer' }).click();
  await page.getByRole('button', { name: 'New page' }).first().waitFor({ timeout: 60_000 });
  await sleep(1500);
  screen('3-home.png');
  await page.getByRole('button', { name: 'New page' }).first().click();
  await page.getByLabel('Page title').fill('Trip to Maine');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Book the cabin by Friday');
  await page.locator('.save', { hasText: 'Saved' }).waitFor();
  screen('4-first-note.png');
  // Typed right before closing: must still be saved.
  await page.keyboard.press('Enter');
  await page.keyboard.type('Last line before closing');
} catch (e) { screen('error.png'); throw e; }
await close(browser);
ok(markdown().includes('Book the cabin') && markdown().includes('Last line before closing'), 'the note is a plain file on disk, last line included') || console.log(fs.readdirSync(path.join(data, 'markdown')), markdown());

({ browser, page } = await open());
await page.locator('.tree a', { hasText: 'Trip to Maine' }).click({ timeout: 60_000 });
await page.getByText('Last line before closing').first().waitFor();
ok(true, 'second launch goes straight to the notes');
screen('5-reopened.png');

// Updating with the app still open: the installer closes it, or (seen on Windows on Arm) says to close it first.
// Either is fine as long as nothing is lost. The download page tells people to close it, which must always work.
const busy = spawnSync(installer, ['/S'], { encoding: 'utf8' });
const refused = /is running! Please close it/.test(busy.stdout + busy.stderr);
ok(busy.status === 0 || refused, `update with the app open: ${refused ? 'asks to close it first' : 'closes it and installs'}`);
await browser.close().catch(() => {});
await sleep(2000);
ps(`(Get-Process own-your-notes -ErrorAction SilentlyContinue).CloseMainWindow()`);
await until('old copy is closed', async () => !running(), 40_000);
install('installs again on top once the app is closed');
({ browser, page } = await open());
await page.locator('.tree a', { hasText: 'Trip to Maine' }).click({ timeout: 60_000 });
await page.getByText('Last line before closing').first().waitFor();
ok(true, 'the note is still there after updating');
await close(browser);

spawnSync(path.join(app, 'uninstall.exe'), ['/S']);
await until('uninstalls', async () => !fs.existsSync(exe), 40_000);
ok(markdown().includes('Last line before closing') && fs.existsSync(path.join(data, 'notes.db')), 'uninstalling leaves the notes alone');
process.exit(process.exitCode || 0);
