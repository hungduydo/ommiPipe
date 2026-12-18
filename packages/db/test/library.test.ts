import { describe, expect, it } from 'vitest';
import { urlSha256 } from '../src/library.js';

describe('urlSha256', () => {
  it('is the sha256 of the UTF-8 bytes, 32 bytes long', () => {
    expect(urlSha256('abc').toString('hex')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(urlSha256('https://vi.example.com/đà-nẵng')).toHaveLength(32);
  });

  it('does not normalise: a different spelling is a different source', () => {
    expect(urlSha256('https://example.com/a')).not.toEqual(urlSha256('https://example.com/a/'));
  });
});
