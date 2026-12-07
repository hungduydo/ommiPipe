import pg from 'pg';

export interface PoolOptions {
  max?: number;
  connectionTimeoutMillis?: number;
  /** Called when an idle client errors (for example the database restarts); the pool replaces it. */
  onError?: (error: Error) => void;
}

/** One small pool per process. Drizzle (nuoikenh#71) wraps this same pool. */
export function createPool(connectionString: string, options: PoolOptions = {}): pg.Pool {
  const pool = new pg.Pool({
    connectionString,
    max: options.max ?? 5,
    connectionTimeoutMillis: options.connectionTimeoutMillis ?? 2000,
  });
  // Without a listener an idle-client error would crash the process.
  pool.on('error', (error) => options.onError?.(error));
  return pool;
}
