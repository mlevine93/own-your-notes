import { describe, expect, it } from 'vitest';
import { inGroups } from '../src/web/ingroups';

// The background copy for offline reading uses this (src/web/offline.ts).
describe('inGroups', () => {
  it('does every item once, in order, never more than a group at a time', async () => {
    const items = Array.from({ length: 10 }, (_, i) => i);
    const started: number[] = [];
    let running = 0;
    let most = 0;
    await inGroups(items, 4, 0, async (i) => {
      started.push(i);
      most = Math.max(most, ++running);
      await new Promise((r) => setTimeout(r, 1));
      running--;
      return true;
    });
    expect(started).toEqual(items);
    expect(most).toBe(4);
  });

  it('stops after the group in which one says stop (no connection), so nothing else is asked for', async () => {
    const started: number[] = [];
    await inGroups([0, 1, 2, 3, 4, 5, 6, 7, 8], 4, 0, async (i) => {
      started.push(i);
      return i !== 1;
    });
    expect(started).toEqual([0, 1, 2, 3]);
  });
});
