/** Anything that runs a parameterised query: a `pg.Pool`, a `pg.PoolClient`, or a test double. */
export interface SqlClient {
  query<R extends object = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: R[] }>;
}
