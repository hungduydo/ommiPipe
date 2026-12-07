// commit-emails (nuoikenh#72, D40): fails when a commit in the checked range has an author or committer
// email other than the owner's GitHub noreply address. Run by the `commit-emails` job in
// .github/workflows/ci.yml with Node's built-in type stripping:
//   RANGE_BASE=<sha> RANGE_HEAD=<sha> node tools/ci/src/commit-emails.ts
// RANGE_BASE empty or all zeros (a new branch, the first push) checks every commit reachable from RANGE_HEAD.
// No dependencies and no relative imports, so it runs straight from a checkout without `pnpm install`.
//
// The log never prints a rejected address: the repository and its CI logs are public, and a work
// email is exactly what this check keeps out of them.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** The owner's GitHub noreply address (D40, CONTRIBUTING "Public repository"). */
export const OWNER_NOREPLY = '19958470+hungduydo@users.noreply.github.com';

/** Bots whose commits come through pull requests. Their addresses are GitHub noreply, not personal. */
export const BOT_AUTHORS = ['49699333+dependabot[bot]@users.noreply.github.com'] as const;

/** GitHub's own committer for squash merges made in the web UI (the author stays the PR author). */
export const GITHUB_WEB_COMMITTER = 'noreply@github.com';

export interface CommitIdentity {
  sha: string;
  author: string;
  committer: string;
}

export interface Policy {
  authors: readonly string[];
  committers: readonly string[];
}

export const DEFAULT_POLICY: Policy = {
  authors: [OWNER_NOREPLY, ...BOT_AUTHORS],
  committers: [OWNER_NOREPLY, ...BOT_AUTHORS, GITHUB_WEB_COMMITTER],
};

const SEP = '\x1f';
export const LOG_FORMAT = ['%H', '%ae', '%ce'].join('%x1f');

/** Parses `git log --format=<LOG_FORMAT>` output. */
export function parseLog(text: string): CommitIdentity[] {
  return text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => {
      const [sha = '', author = '', committer = ''] = line.split(SEP);
      return { sha, author: author.trim().toLowerCase(), committer: committer.trim().toLowerCase() };
    });
}

/** One message per bad identity; an empty list means the range is clean. Messages never include the address. */
export function evaluateEmails(commits: CommitIdentity[], policy: Policy = DEFAULT_POLICY): string[] {
  const authors = new Set(policy.authors.map((e) => e.toLowerCase()));
  const committers = new Set(policy.committers.map((e) => e.toLowerCase()));
  const problems: string[] = [];
  for (const c of commits) {
    const short = c.sha.slice(0, 7) || '(unknown)';
    if (!authors.has(c.author)) problems.push(`${short}: author email is not the owner's noreply address`);
    if (!committers.has(c.committer)) problems.push(`${short}: committer email is not the owner's noreply address`);
  }
  return problems;
}

const isZeroSha = (sha: string) => /^0+$/.test(sha);

/** git log arguments for the range; a missing or all-zero base means "everything reachable from head". */
export function rangeArgs(base: string | undefined, head: string): string[] {
  if (!head) throw new Error('RANGE_HEAD is required');
  return base && !isZeroSha(base) ? [`${base}..${head}`] : [head];
}

function main(): number {
  const head = process.env.RANGE_HEAD ?? '';
  const base = process.env.RANGE_BASE;
  let commits: CommitIdentity[];
  try {
    const log = execFileSync('git', ['log', `--format=${LOG_FORMAT}`, ...rangeArgs(base, head)], { encoding: 'utf8' });
    commits = parseLog(log);
  } catch (e) {
    // Fail closed: a range we cannot read is not a clean range.
    console.error(`commit-emails: cannot read the commit range (${(e as Error).message.split('\n')[0]})`);
    return 1;
  }
  const problems = evaluateEmails(commits);
  if (problems.length === 0) {
    console.log(`commit-emails: ${commits.length} commit(s) checked, all use the owner's noreply address`);
    return 0;
  }
  for (const p of problems) console.error(`commit-emails: ${p}`);
  console.error(
    `Fix: git config user.email ${OWNER_NOREPLY}, then rewrite the listed commits (git rebase -i with --reset-author) and push again.`,
  );
  return 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main();
