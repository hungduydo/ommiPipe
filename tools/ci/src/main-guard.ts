// main-guard (nuoikenh#72): fails when a push to main did not come from a merged pull request with
// green required checks. Run by .github/workflows/main-guard.yml with Node's built-in type stripping:
//   node tools/ci/src/main-guard.ts
// No dependencies and no relative imports, so it runs straight from a checkout without `pnpm install`.
import { fileURLToPath } from 'node:url';

/** The CI job names in .github/workflows/ci.yml that must pass before a merge (engine.yml folded in, nuoikenh#99). */
export const REQUIRED_CHECKS = ['lint', 'typecheck', 'unit', 'integration', 'build', 'gitleaks', 'commit-emails', 'engine'] as const;

export interface PullRef {
  number: number;
  merged_at: string | null;
  merge_commit_sha: string | null;
  base: { ref: string };
  head: { sha: string };
}

export interface CheckRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
}

export interface PushedCommit {
  sha: string;
  /** Pull requests GitHub associates with this commit. */
  pulls: PullRef[];
}

export interface PushFacts {
  forced: boolean;
  commits: PushedCommit[];
  /** Check runs per pull request head sha. */
  checksByHead: Record<string, CheckRun[]>;
  required?: readonly string[];
}

/** Returns one message per problem; an empty list means the push is allowed. */
export function evaluatePush({ forced, commits, checksByHead, required = REQUIRED_CHECKS }: PushFacts): string[] {
  const problems: string[] = [];
  if (forced) problems.push('force push to main');
  if (commits.length === 0) problems.push('push to main with no commits to verify');
  for (const { sha, pulls } of commits) {
    const short = sha.slice(0, 7);
    const pr = pulls.find((p) => p.merged_at && p.merge_commit_sha === sha && p.base.ref === 'main');
    if (!pr) {
      problems.push(`${short} is not the merge commit of a merged pull request into main`);
      continue;
    }
    const latest = latestByName(checksByHead[pr.head.sha] ?? []);
    const bad = required.filter((name) => latest.get(name)?.conclusion !== 'success');
    if (bad.length > 0) {
      const detail = bad.map((name) => `${name}=${latest.get(name)?.conclusion ?? latest.get(name)?.status ?? 'missing'}`);
      problems.push(`${short} from PR #${pr.number} merged without green checks: ${detail.join(', ')}`);
    }
  }
  return problems;
}

/** A re-run creates a new check run with the same name; only the newest one counts. */
function latestByName(runs: CheckRun[]): Map<string, CheckRun> {
  const latest = new Map<string, CheckRun>();
  for (const run of runs) {
    const seen = latest.get(run.name);
    if (!seen || run.id > seen.id) latest.set(run.name, run);
  }
  return latest;
}

// ----------------------------------------------------------------------------------- GitHub I/O

const ZERO_SHA = /^0+$/;

async function github<T>(path: string, token: string): Promise<T> {
  const res = await fetch(`https://api.github.com${path}`, {
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
  });
  if (!res.ok) throw new Error(`GitHub API ${path}: ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

export async function collectFacts(env: NodeJS.ProcessEnv): Promise<PushFacts> {
  const token = need(env, 'GITHUB_TOKEN');
  const repo = need(env, 'GITHUB_REPOSITORY');
  const before = need(env, 'PUSH_BEFORE');
  const after = need(env, 'PUSH_AFTER');
  const shas = ZERO_SHA.test(before)
    ? [after]
    : (await github<{ commits: { sha: string }[] }>(`/repos/${repo}/compare/${before}...${after}`, token)).commits.map((c) => c.sha);
  const commits: PushedCommit[] = [];
  const checksByHead: Record<string, CheckRun[]> = {};
  for (const sha of shas) {
    const pulls = await github<PullRef[]>(`/repos/${repo}/commits/${sha}/pulls`, token);
    commits.push({ sha, pulls });
    for (const pr of pulls) {
      if (pr.merge_commit_sha !== sha || checksByHead[pr.head.sha]) continue;
      const { check_runs } = await github<{ check_runs: CheckRun[] }>(
        `/repos/${repo}/commits/${pr.head.sha}/check-runs?per_page=100`,
        token,
      );
      checksByHead[pr.head.sha] = check_runs;
    }
  }
  return { forced: env.PUSH_FORCED === 'true', commits, checksByHead };
}

async function alert(env: NodeJS.ProcessEnv, problems: string[]): Promise<void> {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) {
    console.log('::notice::TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID not set; the failed run and GitHub email are the alert');
    return;
  }
  const text = [`main-guard: unreviewed push to ${env.GITHUB_REPOSITORY} by ${env.PUSHER ?? 'unknown'}`, ...problems, env.RUN_URL ?? '']
    .filter(Boolean)
    .join('\n');
  const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text, disable_web_page_preview: true }),
  });
  if (!res.ok) console.log(`::warning::Telegram alert failed: ${res.status}`);
}

function need(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

async function main(): Promise<void> {
  const problems = evaluatePush(await collectFacts(process.env));
  if (problems.length === 0) {
    console.log('main-guard: every pushed commit is a merged pull request with green checks');
    return;
  }
  for (const p of problems) console.log(`::error::${p}`);
  await alert(process.env, problems);
  process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    // An API failure must not pass silently: the guard fails closed.
    console.log(`::error::main-guard could not verify the push: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
