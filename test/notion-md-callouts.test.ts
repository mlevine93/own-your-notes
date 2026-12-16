// Notion's Markdown & CSV export writes callouts as <aside> HTML and block equations as $$ fences.
// They come in as callout and equation blocks (they used to become a quote and plain text).
import { it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/server/db.js';
import { Store } from '../src/server/store.js';
import { Files } from '../src/server/files.js';
import { importNotionFolder } from '../src/server/import/notion.js';
import { blocksToText } from '../src/server/convert.js';

it('callouts and block equations from a Markdown export keep their type; nothing is dropped', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-mdc-'));
  const src = path.join(dir, 'Export-x');
  fs.mkdirSync(src);
  fs.writeFileSync(
    path.join(src, 'Notes 0123456789abcdef0123456789abcdef.md'),
    [
      '# Notes',
      '',
      'Before',
      '',
      '<aside>',
      '⚠️ Check the **rent roll** first',
      '',
      '</aside>',
      '',
      '<aside>',
      'No icon here',
      '</aside>',
      '',
      '$$',
      'NOI = EGI - OpEx',
      '$$',
      '',
      '- a list item',
      '',
      'After',
    ].join('\n'),
  );
  const db = openDb(dir);
  const store = new Store(db);
  const report = await importNotionFolder(store, new Files(db, dir), src);
  expect(report.warnings.filter((w) => w.includes('Could not format'))).toEqual([]);
  const page = store.get((store.tree() as { id: string }[])[0].id);
  const blocks = page.content as any[];
  expect(blocks.map((b) => b.type)).toEqual(['paragraph', 'callout', 'callout', 'equation', 'bulletListItem', 'paragraph']);
  expect(blocks[1].props.icon).toBe('⚠️');
  expect(blocksToText([blocks[1]])).toContain('Check the rent roll first');
  expect(blocks[1].content.some((c: any) => c.styles?.bold && c.text === 'rent roll')).toBe(true);
  expect(blocks[2].props.icon).toBe('💡');
  expect(blocksToText([blocks[2]])).toContain('No icon here');
  expect(blocks[3].props.latex).toBe('NOI = EGI - OpEx');
  expect(JSON.stringify(blocks)).not.toContain('OYNBLOCK');
});
