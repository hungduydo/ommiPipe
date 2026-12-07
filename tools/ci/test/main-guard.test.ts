import { describe, expect, it } from 'vitest';
import { evaluatePush, REQUIRED_CHECKS, type CheckRun, type PullRef } from '../src/main-guard.ts';

const MERGE = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);

const pr = (over: Partial<PullRef> = {}): PullRef => ({
  number: 7,
  merged_at: '2026-12-03T10:00:00Z',
  merge_commit_sha: MERGE,
  base: { ref: 'main' },
  head: { sha: HEAD },
  ...over,
});

let id = 0;
const run = (name: string, conclusion: string | null = 'success', status = 'completed'): CheckRun => ({
  id: ++id,
  name,
  status,
  conclusion,
});
const green = () => REQUIRED_CHECKS.map((n) => run(n));

describe('evaluatePush', () => {
  it('allows the merge commit of a merged PR with all checks green', () => {
    expect(evaluatePush({ forced: false, commits: [{ sha: MERGE, pulls: [pr()] }], checksByHead: { [HEAD]: green() } })).toEqual([]);
  });

  it('rejects a direct push with no pull request', () => {
    expect(evaluatePush({ forced: false, commits: [{ sha: MERGE, pulls: [] }], checksByHead: {} })).toEqual([
      'aaaaaaa is not the merge commit of a merged pull request into main',
    ]);
  });

  it('rejects a commit that only belongs to an open (unmerged) PR', () => {
    const facts = { forced: false, commits: [{ sha: MERGE, pulls: [pr({ merged_at: null, merge_commit_sha: null })] }], checksByHead: { [HEAD]: green() } };
    expect(evaluatePush(facts)).toHaveLength(1);
  });

  it('rejects a PR merged into another branch', () => {
    const facts = { forced: false, commits: [{ sha: MERGE, pulls: [pr({ base: { ref: 'develop' } })] }], checksByHead: { [HEAD]: green() } };
    expect(evaluatePush(facts)[0]).toMatch(/not the merge commit/);
  });

  it('rejects a PR merged with a failing check, naming it', () => {
    const checks = [...green().filter((c) => c.name !== 'unit'), run('unit', 'failure')];
    expect(evaluatePush({ forced: false, commits: [{ sha: MERGE, pulls: [pr()] }], checksByHead: { [HEAD]: checks } })).toEqual([
      'aaaaaaa from PR #7 merged without green checks: unit=failure',
    ]);
  });

  it('rejects a PR merged with a missing or still-running check', () => {
    const checks = [...green().filter((c) => !['build', 'integration'].includes(c.name)), run('integration', null, 'in_progress')];
    const [problem] = evaluatePush({ forced: false, commits: [{ sha: MERGE, pulls: [pr()] }], checksByHead: { [HEAD]: checks } });
    expect(problem).toContain('integration=in_progress');
    expect(problem).toContain('build=missing');
  });

  it('rejects when no check runs were found for the PR head', () => {
    expect(evaluatePush({ forced: false, commits: [{ sha: MERGE, pulls: [pr()] }], checksByHead: {} })[0]).toMatch(/lint=missing/);
  });

  it('uses the newest run when a check was re-run', () => {
    const checks = [run('unit', 'failure'), ...green()];
    expect(evaluatePush({ forced: false, commits: [{ sha: MERGE, pulls: [pr()] }], checksByHead: { [HEAD]: checks } })).toEqual([]);
    const rerunFailed = [...green(), run('unit', 'failure')];
    expect(evaluatePush({ forced: false, commits: [{ sha: MERGE, pulls: [pr()] }], checksByHead: { [HEAD]: rerunFailed } })).toHaveLength(1);
  });

  it('treats skipped or neutral required checks as not green', () => {
    const checks = [...green().filter((c) => c.name !== 'lint'), run('lint', 'skipped')];
    expect(evaluatePush({ forced: false, commits: [{ sha: MERGE, pulls: [pr()] }], checksByHead: { [HEAD]: checks } })[0]).toMatch(/lint=skipped/);
  });

  it('checks every commit of a multi-commit push', () => {
    const direct = 'c'.repeat(40);
    const problems = evaluatePush({
      forced: false,
      commits: [{ sha: MERGE, pulls: [pr()] }, { sha: direct, pulls: [] }],
      checksByHead: { [HEAD]: green() },
    });
    expect(problems).toEqual(['ccccccc is not the merge commit of a merged pull request into main']);
  });

  it('rejects a force push even when the commit is a green merge', () => {
    expect(evaluatePush({ forced: true, commits: [{ sha: MERGE, pulls: [pr()] }], checksByHead: { [HEAD]: green() } })).toEqual(['force push to main']);
  });

  it('requires the engine check (nuoikenh#69) and rejects a merge without it', () => {
    expect(REQUIRED_CHECKS).toContain('engine');
    const withoutEngine = green().filter((c) => c.name !== 'engine');
    const problems = evaluatePush({ forced: false, commits: [{ sha: MERGE, pulls: [pr()] }], checksByHead: { [HEAD]: withoutEngine } });
    expect(problems.join('\n')).toMatch(/engine/);
  });

  it('rejects an empty push', () => {
    expect(evaluatePush({ forced: false, commits: [], checksByHead: {} })).toEqual(['push to main with no commits to verify']);
  });
});
