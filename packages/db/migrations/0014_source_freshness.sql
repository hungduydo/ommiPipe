-- hand-written (nuoikenh#103, design #62 §1 and §6): the freshness windows of source.discover are policy
-- values, not code (BA, 2026-12-03). A candidate is fresh while now() - published_at <= the window, so 3 days
-- is exactly the 72-hour news cutoff. `news` and `other` sources use the news window, `reference` and
-- `data` the reference window (freshnessKeyOf in @nuoikenh/domain). Both are `days` values, which
-- policy_value_ok (0006) already checks, so set_policy refuses anything but a whole number from 1 to 730.
INSERT INTO policy_keys (key, description, value_schema) VALUES
  ('freshness.news_days', 'Days after publication a news (or other) source candidate stays fresh; older is stale.', 'days'),
  ('freshness.reference_days', 'Days after publication a reference (or data) source candidate stays fresh; older is stale.', 'days');
--> statement-breakpoint
SELECT set_policy(key, value, 'system', 'migration 0014_source_freshness', reason)
FROM (VALUES
  ('freshness.news_days', '3'::jsonb, 'Initial value from nuoikenh#62 (BA, 2026-12-03): 72 hours for news sources'),
  ('freshness.reference_days', '365'::jsonb, 'Initial value from nuoikenh#62 (BA, 2026-12-03): 365 days for reference sources')
) AS seed(key, value, reason)
ORDER BY key;
