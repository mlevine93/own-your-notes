import { describe, it, expect } from 'vitest';
import { pastedLink } from '../src/shared/embed';

describe('pasted link', () => {
  it('only a single http(s) link counts', () => {
    expect(pastedLink('  https://youtu.be/abc?t=3 \n')).toBe('https://youtu.be/abc?t=3');
    expect(pastedLink('http://example.org')).toBe('http://example.org');
    expect(pastedLink('see https://example.org')).toBeNull();
    expect(pastedLink('https://a.org https://b.org')).toBeNull();
    expect(pastedLink('javascript:alert(1)')).toBeNull();
    expect(pastedLink('ftp://example.org/x')).toBeNull();
    expect(pastedLink('https://' + 'a'.repeat(2100))).toBeNull();
    expect(pastedLink('')).toBeNull();
  });
});
