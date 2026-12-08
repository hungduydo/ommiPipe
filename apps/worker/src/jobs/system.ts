import type { CronJob } from './types.js';

/**
 * Sample cron job: every minute, proves the scheduler and a worker are alive by reading the
 * database clock. With two or more workers it still runs once per minute (the AC for nuoikenh#71).
 */
export const cronCheckJob: CronJob = {
  name: 'system.cron_check',
  cron: '* * * * *',
  async run({ db, now }) {
    const { rows } = await db.query<{ db_now: Date }>('select now() as db_now');
    return { ranAt: now().toISOString(), dbNow: rows[0]?.db_now };
  },
};
