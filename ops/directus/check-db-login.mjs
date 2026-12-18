// Runs before Directus starts (nuoikenh#89, TL design): Directus must log in as directus_rw, a member of
// app, never as the database owner or a superuser, whose rights would skip every guard that rests on grants
// (review_mode, the column update lists, the token secrets). It also refuses SESSION_COOKIE_SAME_SITE=None,
// which would let a cross-site form post through the nuoikenh-api extension (ADR-021, TL on #87).
// Exits 0 when the login is right, 1 otherwise; docker-compose.yml starts Directus only after it.
// Uses the pg driver Directus itself ships, so nothing is installed into the image.
import { createRequire } from 'node:module';

const fail = (msg) => {
  console.error(JSON.stringify({ level: 'error', service: 'directus', msg }));
  process.exit(1);
};

const sameSite = (process.env.SESSION_COOKIE_SAME_SITE ?? 'lax').toLowerCase();
if (!['lax', 'strict'].includes(sameSite)) fail(`SESSION_COOKIE_SAME_SITE is ${sameSite}; it must be lax or strict (ADR-021)`);
if (!process.env.DB_USER) fail('DB_USER is not set');

const directus = createRequire('/directus/cli.js');
const pg = createRequire(directus.resolve('@directus/api/package.json'))('pg');
const client = new pg.Client({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT ?? 5432),
  database: process.env.DB_DATABASE,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  connectionTimeoutMillis: 10_000,
});

let login;
for (let attempt = 1; ; attempt += 1) {
  try {
    await client.connect();
    const { rows } = await client.query(
      `select current_user as "user", r.rolsuper as superuser,
              pg_has_role(current_user, (select nspowner from pg_namespace where nspname = 'public'), 'member') as owns_public,
              pg_has_role(current_user, (select datdba from pg_database where datname = current_database()), 'member') as owns_database,
              pg_has_role(current_user, 'app', 'member') as app,
              exists (select 1 from pg_roles s where s.rolname in ('connector', 'publisher') and pg_has_role(current_user, s.oid, 'member')) as secret
         from pg_roles r where r.rolname = current_user`,
    );
    login = rows[0];
    break;
  } catch (error) {
    // A refused login is final; an unreachable server gets a few more tries.
    if (['28000', '28P01', '3D000'].includes(error.code) || attempt >= 10) fail(`database login as ${process.env.DB_USER} failed: ${error.message}`);
    await new Promise((resolve) => setTimeout(resolve, 1_000 * attempt));
  }
}
await client.end();

if (login.superuser || login.owns_public || login.owns_database) {
  fail(`refusing to start Directus as database role ${login.user}: it is a superuser or the owner; set DB_USER to directus_rw (nuoikenh#89)`);
}
if (!login.app || login.secret) fail(`refusing to start Directus as ${login.user}: it must be a member of app and of neither connector nor publisher`);
console.log(JSON.stringify({ level: 'info', service: 'directus', msg: `database login checked: ${login.user}` }));
