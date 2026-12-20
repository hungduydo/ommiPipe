// Directus collections for the owner (nuoikenh#84, design #61 §4, D37): `niches` and `channels`.
//
// The tables come from the migrations; this script only writes Directus metadata (how each
// collection and field is shown and edited) through the REST API, never DDL. It is idempotent:
// running it again sets the same metadata. The database still guards every write Directus makes:
// niches are never deleted (D29), the posting plan, language tag and timezone are checked, and a
// niche or status change records its period through the channel triggers.
//
// Usage: DIRECTUS_URL=http://localhost:8055 DIRECTUS_ADMIN_EMAIL=… DIRECTUS_ADMIN_PASSWORD=… \
//          node ops/directus/setup-collections.mjs
// In Compose the one-shot `directus-setup` service runs it after Directus is healthy.

const readonly = { readonly: true };
const hidden = { hidden: true, readonly: true };

/** @type {Record<string, { meta: object, fields: Record<string, object> }>} */
export const collections = {
  niches: {
    meta: {
      icon: 'category',
      note: 'Niches are never deleted (D29). A niche with no channel stays listed with its reports.',
      display_template: '{{name}}',
      sort_field: null,
      archive_field: null,
      accountability: 'all',
    },
    fields: {
      id: hidden,
      name: { required: true, interface: 'input', note: 'Unique, ignoring case.', width: 'full' },
      opened_at: { ...readonly, interface: 'datetime', display: 'datetime', width: 'half' },
      notes: { interface: 'input-multiline', width: 'full' },
    },
  },
  channels: {
    meta: {
      icon: 'campaign',
      note: 'One account on one platform. Connect a new account through OAuth (#86); review mode changes only through the review-mode switch (#63).',
      display_template: '{{display_name}} ({{platform}})',
      sort_field: null,
      archive_field: null,
      accountability: 'all',
    },
    fields: {
      id: hidden,
      display_name: { required: true, interface: 'input', width: 'half' },
      niche_id: {
        required: true,
        interface: 'select-dropdown-m2o',
        options: { template: '{{name}}' },
        display: 'related-values',
        display_options: { template: '{{name}}' },
        note: 'A change closes the current niche period and opens a new one; past days stay with the old niche.',
        width: 'half',
      },
      platform: { ...readonly, interface: 'input', display: 'labels', width: 'half' },
      external_account_id: { ...readonly, interface: 'input', width: 'half' },
      language: {
        required: true,
        interface: 'select-dropdown',
        options: { choices: [{ text: 'English', value: 'en' }], allowOther: false },
        display: 'labels',
        note: 'MVP: English only.',
        width: 'half',
      },
      timezone: { required: true, interface: 'input', options: { placeholder: 'Asia/Ho_Chi_Minh' }, note: 'An IANA time zone; the database refuses an unknown one.', width: 'half' },
      posting_plan: {
        interface: 'input-code',
        options: { language: 'JSON', template: '{\n  "posts_per_day": 1,\n  "shorts_per_week": 3\n}' },
        note: 'posts_per_day 0–3, shorts_per_week 0–7.',
        width: 'full',
      },
      review_mode: { ...readonly, interface: 'input', display: 'labels', note: 'Changed only through the review-mode switch (#63), which logs who and why.', width: 'half' },
      status: { ...readonly, interface: 'input', display: 'labels', note: 'Set by activation, pause and resume.', width: 'half' },
      nurtured_from: { ...readonly, interface: 'datetime', width: 'half' },
      token_ref: hidden,
      brand_id: hidden,
    },
  },
};

async function call(base, token, method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 500)}`);
  return text ? JSON.parse(text).data : undefined;
}

/** Applies the metadata above. Returns what it set, for the log and the tests. */
export async function setupCollections({ url, email, password }) {
  const base = url.replace(/\/$/, '');
  const { access_token: token } = await call(base, undefined, 'POST', '/auth/login', { email, password });
  const done = [];
  for (const [collection, { meta, fields }] of Object.entries(collections)) {
    await call(base, token, 'PATCH', `/collections/${collection}`, { meta });
    for (const [field, fieldMeta] of Object.entries(fields)) {
      await call(base, token, 'PATCH', `/fields/${collection}/${field}`, { meta: fieldMeta });
    }
    done.push(`${collection}: ${Object.keys(fields).length} fields`);
  }
  return done;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { DIRECTUS_URL, DIRECTUS_ADMIN_EMAIL, DIRECTUS_ADMIN_PASSWORD } = process.env;
  if (!DIRECTUS_URL || !DIRECTUS_ADMIN_EMAIL || !DIRECTUS_ADMIN_PASSWORD) {
    console.error('set DIRECTUS_URL, DIRECTUS_ADMIN_EMAIL and DIRECTUS_ADMIN_PASSWORD');
    process.exit(2);
  }
  const done = await setupCollections({ url: DIRECTUS_URL, email: DIRECTUS_ADMIN_EMAIL, password: DIRECTUS_ADMIN_PASSWORD });
  console.log(`directus collections set: ${done.join('; ')}`);
}
