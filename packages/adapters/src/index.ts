/**
 * One publishing adapter per platform behind a single `PublishAdapter` interface
 * (ADR-010, ADR-018: Facebook Page, Threads, YouTube). Adapters honour `ADAPTERS_MODE`
 * (dry-run by default; local and staging never publish). Empty in the skeleton (nuoikenh#70).
 */
export {};
