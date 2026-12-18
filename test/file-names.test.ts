// Windows and macOS don't tell "Ai.tsx" from "ai.ts": an import of './Ai' can load the wrong file there
// (the desktop build on macOS failed this way). No two source files may share a name that differs only
// in case or in .ts/.tsx.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

function walk(dir: string, out: string[] = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|js|mjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

describe('source file names', () => {
  it('no two files differ only by letter case or extension (Windows/macOS would mix them up)', () => {
    for (const root of ['src', 'test', 'e2e']) {
      const seen = new Map<string, string>();
      const clashes: string[] = [];
      for (const f of walk(root)) {
        const key = f.replace(/\.(ts|tsx|js|mjs)$/, '').toLowerCase();
        if (seen.has(key)) clashes.push(`${seen.get(key)} and ${f}`);
        else seen.set(key, f);
      }
      expect(clashes).toEqual([]);
    }
  });
});
