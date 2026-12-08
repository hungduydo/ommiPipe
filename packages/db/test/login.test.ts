import { describe, expect, it } from 'vitest';
import { setRuntimePassword } from '../src/login.js';

describe('setRuntimePassword', () => {
  const capture = () => {
    const sent: string[] = [];
    return { sent, db: { query: async (text: string) => (sent.push(text), { rows: [] }) } };
  };

  it('sends the password as an escaped literal: DDL takes no parameters', async () => {
    const { sent, db } = capture();
    await setRuntimePassword(db, `it's a \\ test'; drop table audit_log; --`);
    expect(sent).toEqual([`alter role app_rw password  E'it''s a \\\\ test''; drop table audit_log; --'`]);
  });

  it('refuses an empty or blank password without a query', async () => {
    const { sent, db } = capture();
    await expect(setRuntimePassword(db, '')).rejects.toThrow(/empty/);
    await expect(setRuntimePassword(db, ' \t')).rejects.toThrow(/empty/);
    expect(sent).toEqual([]);
  });
});
