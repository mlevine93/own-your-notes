// Stages everything the desktop app ships next to its own binary:
//   src-tauri/binaries/own-your-notes-node-<target-triple>[.exe]  the Node runtime (Tauri "externalBin")
//   src-tauri/server/                              server.mjs + web/ + node_modules (jsdom, better-sqlite3)
// The server is bundled with esbuild so we ship ~2 packages instead of 16,000 files.
// jsdom (reads its own files at runtime) and better-sqlite3 (native addon) stay real packages.
//
// Usage: node scripts/prepare-sidecar.mjs [--target <rust-triple>]
// Needs `npm run build` in the repo root first (dist/web).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.resolve(here, '..');
const root = path.resolve(desktop, '..');
const tauriDir = path.join(desktop, 'src-tauri');
const stage = path.join(tauriDir, 'server');
const binDir = path.join(tauriDir, 'binaries');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

const argTarget = process.argv.indexOf('--target');
const hostTriple = execFileSync('rustc', ['-vV'], { encoding: 'utf8' }).match(/host: (\S+)/)[1];
const target = argTarget > 0 ? process.argv[argTarget + 1] : process.env.TAURI_TARGET || hostTriple;
console.log(`Preparing desktop sidecar for ${target} (host ${hostTriple})`);

// Rust triple -> Node's platform/arch names.
function nodeTarget(triple) {
  const arch = triple.startsWith('aarch64') ? 'arm64' : triple.startsWith('x86_64') ? 'x64' : null;
  const platform = triple.includes('apple-darwin') ? 'darwin' : triple.includes('windows') ? 'win32' : triple.includes('linux') ? 'linux' : null;
  if (!arch || !platform) throw new Error(`Unsupported target ${triple}`);
  return { platform, arch };
}
const universal = target === 'universal-apple-darwin';
const parts = universal
  ? [{ platform: 'darwin', arch: 'arm64' }, { platform: 'darwin', arch: 'x64' }]
  : [nodeTarget(target)];
const isWin = parts[0].platform === 'win32';

// ---------- 1. server bundle ----------
const webDist = path.join(root, 'dist', 'web');
if (!fs.existsSync(path.join(webDist, 'index.html'))) {
  throw new Error('dist/web is missing. Run `npm run build` in the repo root first.');
}
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });
const rootRequire = createRequire(path.join(root, 'package.json'));
const esbuild = rootRequire('esbuild');
await esbuild.build({
  entryPoints: [path.join(root, 'src/server/index.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile: path.join(stage, 'server.mjs'),
  external: ['jsdom', 'better-sqlite3'],
  // Bundled CommonJS packages call require() for Node built-ins.
  banner: { js: "import { createRequire as __oynRequire } from 'node:module'; const require = __oynRequire(import.meta.url);" },
  logLevel: 'warning',
});
fs.cpSync(webDist, path.join(stage, 'web'), { recursive: true });

// ---------- 2. the two real packages, at the exact versions the repo is tested with ----------
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
const ver = (name) => lock.packages[`node_modules/${name}`].version;
fs.writeFileSync(
  path.join(stage, 'package.json'),
  JSON.stringify({ name: 'own-your-notes-desktop-server', private: true, type: 'module', dependencies: { jsdom: ver('jsdom'), 'better-sqlite3': ver('better-sqlite3') } }, null, 2),
);
execFileSync(npm, ['install', '--omit=dev', '--no-audit', '--no-fund', '--no-package-lock', '--ignore-scripts'], {
  cwd: stage,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
// better-sqlite3 ships N-API prebuilds for every platform and picks one by process.platform/arch.
// Keep only the ones this build can run on; drop sources (only needed to compile).
const bs = path.join(stage, 'node_modules/better-sqlite3');
const keep = new Set(parts.map((p) => `${p.platform}-${p.arch}.node`));
for (const f of fs.readdirSync(path.join(bs, 'prebuilds'))) {
  if (!keep.has(f)) fs.rmSync(path.join(bs, 'prebuilds', f));
}
for (const f of keep) {
  if (!fs.existsSync(path.join(bs, 'prebuilds', f))) throw new Error(`better-sqlite3 has no prebuilt addon ${f}`);
}
for (const d of ['deps', 'src', 'build']) fs.rmSync(path.join(bs, d), { recursive: true, force: true });
// Docs, type definitions and CLI shims aren't needed to run.
(function prune(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === '.bin' || e.name === 'docs') fs.rmSync(p, { recursive: true, force: true });
      else prune(p);
    } else if (/\.(md|markdown|d\.ts|d\.mts|d\.cts|map)$/i.test(e.name)) fs.rmSync(p);
  }
})(path.join(stage, 'node_modules'));

// ---------- 3. Node runtime ----------
fs.mkdirSync(binDir, { recursive: true });
const binOut = path.join(binDir, `own-your-notes-node-${target}${isWin ? '.exe' : ''}`);
const host = nodeTarget(hostTriple);
const nodeVersion = process.versions.node;
async function download(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed (${res.status}): ${url}`);
  return Buffer.from(await res.arrayBuffer());
}
async function officialNode(p) {
  const base = `https://nodejs.org/dist/v${nodeVersion}/`;
  const name = p.platform === 'win32' ? `win-${p.arch}/node.exe` : `node-v${nodeVersion}-${p.platform}-${p.arch}.tar.gz`;
  const sums = (await download(base + 'SHASUMS256.txt')).toString();
  const buf = await download(base + name);
  const sha = createHash('sha256').update(buf).digest('hex');
  if (!sums.includes(`${sha}  ${name}`)) throw new Error(`Checksum mismatch for ${name}`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-node-'));
  if (p.platform === 'win32') {
    fs.writeFileSync(path.join(tmp, 'node.exe'), buf);
    return path.join(tmp, 'node.exe');
  }
  fs.writeFileSync(path.join(tmp, 'node.tgz'), buf);
  execFileSync('tar', ['-xzf', 'node.tgz', `node-v${nodeVersion}-${p.platform}-${p.arch}/bin/node`], { cwd: tmp });
  return path.join(tmp, `node-v${nodeVersion}-${p.platform}-${p.arch}/bin/node`);
}
if (universal) {
  const [arm, x64] = [await officialNode(parts[0]), await officialNode(parts[1])];
  execFileSync('lipo', ['-create', arm, x64, '-output', binOut], { stdio: 'inherit' });
  // `tauri build --target universal-apple-darwin` builds each architecture first, and each of those
  // looks for its own sidecar name, so ship those too (the bundle keeps only the universal one).
  for (const [file, triple] of [[arm, 'aarch64-apple-darwin'], [x64, 'x86_64-apple-darwin']]) {
    const out = path.join(binDir, `own-your-notes-node-${triple}`);
    fs.copyFileSync(file, out);
    fs.chmodSync(out, 0o755);
  }
} else if (parts[0].platform === host.platform && parts[0].arch === host.arch && process.platform === host.platform) {
  // Same machine type: ship the Node that just ran this build (and that better-sqlite3 was installed for).
  fs.copyFileSync(process.execPath, binOut);
} else {
  fs.copyFileSync(await officialNode(parts[0]), binOut);
}
fs.chmodSync(binOut, 0o755);

const size = (p) => {
  const st = fs.statSync(p);
  if (!st.isDirectory()) return st.size;
  return fs.readdirSync(p).reduce((n, f) => n + size(path.join(p, f)), 0);
};
console.log(`Node ${nodeVersion}: ${binOut} (${(size(binOut) / 1e6).toFixed(1)} MB)`);
console.log(`Server: ${stage} (${(size(stage) / 1e6).toFixed(1)} MB)`);
