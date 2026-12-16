import { describe, it, expect } from 'vitest';
import { blocksToMarkdown } from '../src/server/convert.js';

describe('math in the Markdown copy', () => {
  it('writes block math as a math fence and inline math without escaping the LaTeX', async () => {
    const md = await blocksToMarkdown([
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Cap rate ', styles: {} },
          { type: 'math', props: { latex: '\\frac{NOI}{P_{x}} * 100' } },
          { type: 'text', text: ' done', styles: {} },
        ],
        children: [],
      },
      { type: 'toc', props: {}, children: [] },
      { type: 'equation', props: { latex: 'E = mc^2 \\\\ a_1 * b_2' }, children: [] },
    ] as never);
    expect(md).toContain('Cap rate $`\\frac{NOI}{P_{x}} * 100`$ done');
    expect(md).toContain('```math\nE = mc^2 \\\\ a_1 * b_2\n```');
    expect(md).not.toMatch(/<div|toc/); // the table of contents leaves nothing behind
  });
});
