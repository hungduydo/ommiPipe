/** Anything that can run a query: a `pg.Pool`, a client, or a test double. */
export interface Queryable {
  query(sql: string): Promise<unknown>;
}

export type DbHealth =
  | { status: 'up'; latencyMs: number }
  | { status: 'down'; error: string };

/**
 * Runs `select 1` with a timeout. Never throws: a failure or a timeout returns `down`
 * with the reason, which callers log but do not expose over HTTP.
 */
export async function checkDatabase(db: Queryable, timeoutMs = 2000): Promise<DbHealth> {
  const started = performance.now();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs} ms`)), timeoutMs);
  });
  try {
    await Promise.race([db.query('select 1'), timeout]);
    return { status: 'up', latencyMs: Math.round(performance.now() - started) };
  } catch (error) {
    return { status: 'down', error: error instanceof Error ? error.message : String(error) };
  } finally {
    clearTimeout(timer);
  }
}
