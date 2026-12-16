import { it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';

it('app copy and CSS pass the slop guard (banned words, em dashes, shadows, gradients)', () => {
  const r = spawnSync(process.execPath, ['scripts/slop-check.mjs'], { encoding: 'utf8' });
  expect(r.stdout).toBe('No slop found.\n');
  expect(r.status).toBe(0);
});
