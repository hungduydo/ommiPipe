import { describe, expect, it } from 'vitest';
import { parsePolicyValue, PolicyValueError } from '../src/index.js';

describe('parsePolicyValue', () => {
  it('accepts a cosine between 0 and 1', () => {
    expect(parsePolicyValue('collision.same_platform', 'cosine', 0.84)).toBe(0.84);
    expect(parsePolicyValue('collision.same_platform', 'cosine', 0)).toBe(0);
    expect(parsePolicyValue('collision.same_platform', 'cosine', 1)).toBe(1);
  });

  it('rejects a cosine out of range or not a number', () => {
    for (const bad of [-0.01, 1.01, '0.8', null]) {
      expect(() => parsePolicyValue('collision.same_platform', 'cosine', bad)).toThrow(PolicyValueError);
    }
  });

  it('accepts whole days and months from 1, and rejects the rest', () => {
    expect(parsePolicyValue('history.window_days', 'days', 90)).toBe(90);
    expect(parsePolicyValue('retention.audit_months', 'months', 24)).toBe(24);
    for (const bad of [0, -1, 1.5]) {
      expect(() => parsePolicyValue('history.window_days', 'days', bad)).toThrow(/history\.window_days/);
      expect(() => parsePolicyValue('retention.audit_months', 'months', bad)).toThrow(PolicyValueError);
    }
  });

  it('rejects an unknown schema name', () => {
    expect(() => parsePolicyValue('x.y', 'percent', 5)).toThrow(/unknown value schema "percent"/);
    expect(() => parsePolicyValue('x.y', 'toString', 5)).toThrow(/unknown value schema/);
  });
});
