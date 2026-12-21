// The command-line import that docs/SELF-HOSTING.md gives for very large exports.
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const cli = (dataDir: string, ...args: string[]) =>
  spawnSync(process.execPath, ['--import', 'tsx', 'src/server/index.ts', 'import', ...args], { env: { ...process.env, OYN_DATA_DIR: dataDir }, encoding: 'utf8' });

describe('import from the command line', () => {
  it('imports the export and keeps the original .zip in data/imports', () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-cli-'));
    const zip = path.join(__dirname, 'fixtures', 'notion-markdown-export.zip');
    const r = cli(dataDir, zip);
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ pages: 8, databases: 1, rows: 270 });
    const kept = fs.readdirSync(path.join(dataDir, 'imports'));
    expect(kept).toHaveLength(1);
    expect(fs.readFileSync(path.join(dataDir, 'imports', kept[0])).equals(fs.readFileSync(zip))).toBe(true);
  }, 60_000);

  it('says so plainly when the file is not there', () => {
    const r = cli(fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-cli-')), '/nowhere/Export.zip');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('No file at /nowhere/Export.zip');
    expect(r.stderr).not.toContain('    at ');
  }, 60_000);
});
