export type LogLevel = 'info' | 'warn' | 'error';
export type Log = (level: LogLevel, msg: string, extra?: object) => void;

/** One JSON line per event on stdout/stderr, which Compose and the VPS log driver collect. */
export const jsonLog: Log = (level, msg, extra = {}) =>
  console[level](JSON.stringify({ level, time: new Date().toISOString(), service: 'worker', msg, ...extra }));
