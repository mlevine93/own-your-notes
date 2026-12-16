// Runs the release QA checks one after another and writes a results file.
//   node qa/run.mjs                 all checks
//   node qa/run.mjs crash offline   only these
//   node qa/run.mjs --quick         everything except the 10,000-page scale check
// Needs `npm run build` first. Exit code 1 if any check fails.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './lib.mjs';

const CHECKS = {
  crash: ['node', 'qa/crash.mjs'],
  corrupt: ['node', 'qa/corrupt.mjs'],
  roundtrip: ['node', 'qa/roundtrip.mjs'],
  migrate: ['npx', 'tsx', 'qa/migrate.ts'],
  'disk-full': ['node', 'qa/diskfull.mjs'],
  'crash-typing': ['node', 'qa/crash-typing.mjs'],
  offline: ['node', 'qa/offline.mjs'],
  teams: ['node', 'qa/teams.mjs'],
  hosted: ['npx', 'tsx', 'qa/hosted.ts'],
  screens: ['node', 'qa/screens.mjs'],
  scale: ['node', 'qa/scale.mjs'],
};
const args = process.argv.slice(2);
const quick = args.includes('--quick');
let names = args.filter((a) => !a.startsWith('--'));
if (!names.length) names = Object.keys(CHECKS).filter((n) => !(quick && n === 'scale'));
const unknown = names.filter((n) => !CHECKS[n]);
if (unknown.length) { console.error(`Unknown check: ${unknown.join(', ')}. Checks: ${Object.keys(CHECKS).join(', ')}`); process.exit(2); }
if (!fs.existsSync(path.join(ROOT, 'dist/server.js'))) { console.error('Run `npm run build` first.'); process.exit(2); }

const commit = await new Promise((r) => { let o = ''; const p = spawn('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT }); p.stdout.on('data', (d) => (o += d)); p.on('exit', () => r(o.trim() || 'unknown')); });
const lines = [], summary = [];
for (const name of names) {
  const [cmd, ...rest] = CHECKS[name];
  const t = Date.now();
  process.stdout.write(`\n== ${name}\n`);
  const { code, out } = await new Promise((r) => {
    let out = '';
    const p = spawn(cmd, rest, { cwd: ROOT, env: process.env });
    p.stdout.on('data', (d) => { out += d; process.stdout.write(d); });
    p.stderr.on('data', (d) => { out += d; process.stderr.write(d); });
    p.on('exit', (code) => r({ code, out }));
  });
  const rows = out.split('\n').filter((l) => /^(PASS|FAIL|SKIP)\t/.test(l));
  const failed = rows.filter((l) => l.startsWith('FAIL')).length;
  const status = code !== 0 && !failed ? 'CRASHED' : failed ? 'FAIL' : rows.every((l) => l.startsWith('SKIP')) ? 'SKIP' : 'PASS';
  summary.push(`| ${name} | ${status} | ${rows.filter((l) => l.startsWith('PASS')).length}/${rows.length} | ${Math.round((Date.now() - t) / 1000)}s |`);
  lines.push(`\n## ${name}: ${status}\n`, ...rows.map((l) => { const [s, , what, detail] = l.split('\t'); return `- ${s} ${what}${detail ? ` (${detail})` : ''}`; }));
  if (status === 'CRASHED') lines.push('```', out.slice(-1500), '```');
}
const stamp = new Date().toISOString().slice(0, 16).replace(':', '');
const file = process.env.QA_OUT || path.join(ROOT, 'qa', 'results', `qa-${stamp}-${commit}.md`);
fs.mkdirSync(path.dirname(file), { recursive: true });
const bad = summary.filter((s) => / (FAIL|CRASHED) /.test(s)).length;
fs.writeFileSync(file, [`# Release QA, ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC, commit ${commit}`, '', bad ? `**${bad} check(s) failed.**` : 'All checks passed (SKIP = not run here, see the reason).', '', '| Check | Result | Passed | Time |', '|---|---|---|---|', ...summary, ...lines, ''].join('\n'));
console.log(`\n${summary.join('\n')}\n\nResults: ${file}`);
process.exitCode = bad ? 1 : 0;
