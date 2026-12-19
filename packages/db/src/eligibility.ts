import type { SqlClient } from './sql.js';

export type EligibilityPlatform = 'facebook' | 'threads' | 'youtube';

export interface EligibilityInput {
  sourceIds?: readonly string[];
  assetIds?: readonly string[];
  /** The consents the proposed use requires (rule 2: a recorded voice, a likeness). */
  consentIds?: readonly string[];
  platform: EligibilityPlatform;
  /** The proposed use, matched against `permitted_uses` and a consent's `scope`. */
  use: string;
  /** Selection time, or the instant right before the platform call in the publish transaction. */
  at: Date;
}

export interface SubjectEligibility {
  subjectKind: 'source' | 'asset' | 'consent';
  subjectId: string;
  eligible: boolean;
  /** When this subject stops being usable; null when it has no expiry. */
  limitAt: Date | null;
  /** Empty when eligible; otherwise every reason, e.g. `class_unknown`, `expired`, `no_decision`. */
  reasons: string[];
}

export interface Eligibility {
  /** True only when every subject is eligible at `at`. */
  eligible: boolean;
  /** The earliest `limitAt` of all subjects (BA rule 5); null when none expires. */
  limitAt: Date | null;
  subjects: SubjectEligibility[];
}

/**
 * Runs `eligibility()` (data-model §4) and folds its rows into one answer. Postgres refuses (22023)
 * an empty check, a null id, and a missing platform, use or time, so an empty input never reads as
 * eligible.
 */
export async function checkEligibility(db: SqlClient, input: EligibilityInput): Promise<Eligibility> {
  const { rows } = await db.query<{ subject_kind: SubjectEligibility['subjectKind']; subject_id: string; verdict: string; limit_at: Date | null; reasons: string[] }>(
    'select subject_kind, subject_id, verdict, limit_at, reasons from eligibility($1::uuid[], $2::uuid[], $3::uuid[], $4::platform, $5, $6)',
    [input.sourceIds ?? [], input.assetIds ?? [], input.consentIds ?? [], input.platform, input.use, input.at],
  );
  const subjects = rows.map((r) => ({
    subjectKind: r.subject_kind,
    subjectId: r.subject_id,
    eligible: r.verdict === 'eligible',
    limitAt: r.limit_at,
    reasons: r.reasons,
  }));
  const limits = subjects.flatMap((s) => (s.limitAt ? [s.limitAt.getTime()] : []));
  return {
    eligible: subjects.length > 0 && subjects.every((s) => s.eligible),
    limitAt: limits.length > 0 ? new Date(Math.min(...limits)) : null,
    subjects,
  };
}
