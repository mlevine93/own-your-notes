import { describe, it, expect } from 'vitest';
import { blocksToMarkdown } from '../src/server/convert.js';

const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text, styles: {} }], children: [] });

describe('columns in the Markdown copy', () => {
  it('writes each column’s blocks in order, left column first', async () => {
    const md = await blocksToMarkdown([
      p('Before'),
      {
        type: 'columns',
        props: {},
        children: [
          { type: 'column', props: { width: 1 }, children: [p('Left one'), p('Left two')] },
          { type: 'column', props: { width: 2 }, children: [p('Right')] },
        ],
      },
      p('After'),
    ] as never);
    expect(md.indexOf('Before')).toBeLessThan(md.indexOf('Left one'));
    expect(md.indexOf('Left one')).toBeLessThan(md.indexOf('Left two'));
    expect(md.indexOf('Left two')).toBeLessThan(md.indexOf('Right'));
    expect(md.indexOf('Right')).toBeLessThan(md.indexOf('After'));
  });
});
