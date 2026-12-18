import { describe, expect, it } from 'vitest';
import { DatabaseLoginError, setRuntimePassword, waitForDatabaseLogin } from '../src/login.js';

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

  // QA bounce 2: parallel ALTER ROLE on the cluster-wide role failed `migrate` with XX000.
  const concurrent = () => Object.assign(new Error('tuple concurrently updated'), { code: 'XX000' });
  const failing = (errors: Error[]) => {
    const sent: string[] = [];
    const db = {
      query: async (text: string) => {
        sent.push(text);
        const error = errors.shift();
        if (error) throw error;
        return { rows: [] };
      },
    };
    return { sent, db };
  };

  it('retries "tuple concurrently updated" (XX000) and then succeeds', async () => {
    const { sent, db } = failing([concurrent(), concurrent()]);
    const waits: number[] = [];
    await setRuntimePassword(db, 'pw', { sleep: async (ms) => void waits.push(ms) });
    expect(sent).toHaveLength(3);
    expect(waits).toEqual([25, 50]);
  });

  it('gives up after the last attempt and throws the XX000', async () => {
    const { sent, db } = failing([concurrent(), concurrent(), concurrent()]);
    await expect(setRuntimePassword(db, 'pw', { attempts: 3, sleep: async () => undefined })).rejects.toMatchObject({ code: 'XX000' });
    expect(sent).toHaveLength(3);
  });

  it('does not retry any other error, also not another XX000', async () => {
    for (const error of [Object.assign(new Error('role "app_rw" does not exist'), { code: '42704' }), Object.assign(new Error('cache lookup failed'), { code: 'XX000' })]) {
      const { sent, db } = failing([error]);
      await expect(setRuntimePassword(db, 'pw', { sleep: async () => undefined })).rejects.toBe(error);
      expect(sent).toHaveLength(1);
    }
  });
});

describe('waitForDatabaseLogin', () => {
  const refused = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), { code: 'ECONNREFUSED' });
  /** A fake client: fails with each error in turn, then answers with `row`. */
  const client = (errors: Error[], row: object) => {
    let calls = 0;
    return {
      get calls() {
        return calls;
      },
      query: async <R extends object>(): Promise<{ rows: R[] }> => {
        calls++;
        const error = errors.shift();
        if (error) throw error;
        return { rows: [row as R] };
      },
    };
  };
  // A fake clock that sleep() moves forward, so the tests do not wait.
  const fakeTime = () => {
    let t = 0;
    return { now: () => t, sleep: async (ms: number) => void (t += ms), slept: () => t };
  };

  it('TL fix 1: the database is down at start, then answers as a superuser → it refuses to run', async () => {
    const db = client([refused, refused], { user: 'nuoikenh', superuser: true, ownsPublic: true });
    const time = fakeTime();
    const retries: number[] = [];
    await expect(
      waitForDatabaseLogin(db, { restricted: true, ...time, onRetry: (_, delay) => retries.push(delay) }),
    ).rejects.toThrow(/refusing to run as database role nuoikenh: it is a superuser/);
    expect(db.calls).toBe(3);
    expect(retries).toEqual([500, 1_000]);
  });

  it('returns the login once the database answers as app_rw', async () => {
    const db = client([refused], { user: 'app_rw', superuser: false, ownsPublic: false });
    await expect(waitForDatabaseLogin(db, { restricted: true, ...fakeTime() })).resolves.toEqual({ user: 'app_rw', superuser: false, ownsPublic: false });
  });

  it('gives up after the timeout with a DatabaseLoginError, backing off up to 8 s', async () => {
    const db = { query: async () => Promise.reject(refused) };
    const time = fakeTime();
    const retries: number[] = [];
    const error = await waitForDatabaseLogin(db, { restricted: true, timeoutMs: 30_000, ...time, onRetry: (_, delay) => retries.push(delay) }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DatabaseLoginError);
    expect((error as Error).message).toMatch(/not reachable within 30 s/);
    expect(retries.slice(0, 6)).toEqual([500, 1_000, 2_000, 4_000, 8_000, 8_000]);
    expect(time.slept()).toBe(30_000);
  });

  it('does not retry a refused password', async () => {
    const db = client([Object.assign(new Error('password authentication failed for user "app_rw"'), { code: '28P01' })], {});
    await expect(waitForDatabaseLogin(db, { restricted: true, ...fakeTime() })).rejects.toMatchObject({ name: 'DatabaseLoginError', code: '28P01' });
    expect(db.calls).toBe(1);
  });
});
