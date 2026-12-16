// QA 2026-12-16: sign-in had no limit on wrong passwords.
import { describe, it, expect } from 'vitest';
import { Throttle } from '../src/server/throttle.js';

describe('sign-in throttle', () => {
  it('blocks one email from one address after 10 wrong passwords, for 15 minutes', () => {
    let now = 0;
    const t = new Throttle(10, 50, 15 * 60_000, () => now);
    for (let i = 0; i < 10; i++) { expect(t.wait('A@x.com', '1.1.1.1')).toBe(0); t.failed('a@x.com', '1.1.1.1'); }
    expect(t.wait('a@x.com', '1.1.1.1')).toBe(15);
    expect(t.wait('a@x.com', '2.2.2.2')).toBe(0); // the real person on another network still gets in
    expect(t.wait('b@x.com', '1.1.1.1')).toBe(0);
    now += 15 * 60_000 + 1;
    expect(t.wait('a@x.com', '1.1.1.1')).toBe(0);
  });
  it('a right password clears that address; guessing from many addresses hits the per-email limit', () => {
    const t = new Throttle(10, 50);
    for (let i = 0; i < 5; i++) t.failed('a@x.com', '1.1.1.1');
    t.succeeded('a@x.com', '1.1.1.1');
    for (let i = 0; i < 9; i++) t.failed('a@x.com', '1.1.1.1');
    expect(t.wait('a@x.com', '1.1.1.1')).toBe(0);
    for (let i = 0; i < 50; i++) t.failed('c@x.com', `10.0.0.${i}`);
    expect(t.wait('c@x.com', '9.9.9.9')).toBeGreaterThan(0);
  });
});
