import { afterEach, describe, expect, it, vi } from 'vitest';
import { uuid } from '../src/web/uuid';

// Browsers only have crypto.randomUUID on https or localhost. A self-hosted install opened over plain
// http on a home network used to show a blank page because the app called it at startup.
describe('uuid', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('makes v4 ids without crypto.randomUUID (plain http)', () => {
    const real = globalThis.crypto;
    vi.stubGlobal('crypto', { getRandomValues: (a: Uint8Array<ArrayBuffer>) => real.getRandomValues(a) });
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const id = uuid();
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      seen.add(id);
    }
    expect(seen.size).toBe(200);
  });
  it('uses crypto.randomUUID when the browser has it', () => {
    expect(uuid()).toMatch(/^[0-9a-f-]{36}$/);
  });
});
