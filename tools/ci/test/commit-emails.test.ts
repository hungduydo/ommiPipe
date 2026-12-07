import { describe, expect, it } from 'vitest';
import {
  BOT_AUTHORS,
  evaluateEmails,
  GITHUB_WEB_COMMITTER,
  LOG_FORMAT,
  OWNER_NOREPLY,
  parseLog,
  rangeArgs,
  type CommitIdentity,
} from '../src/commit-emails.js';

const WORK = 'someone@example-company.com';
const commit = (author: string, committer = author, sha = 'a'.repeat(40)): CommitIdentity => ({ sha, author, committer });

describe('evaluateEmails', () => {
  it('passes the owner noreply address as author and committer', () => {
    expect(evaluateEmails([commit(OWNER_NOREPLY)])).toEqual([]);
  });

  it('passes an empty range', () => {
    expect(evaluateEmails([])).toEqual([]);
  });

  it('fails a work email', () => {
    expect(evaluateEmails([commit(WORK)])).toEqual([
      "aaaaaaa: author email is not the owner's noreply address",
      "aaaaaaa: committer email is not the owner's noreply address",
    ]);
  });

  it('fails a noreply author with a work committer', () => {
    expect(evaluateEmails([commit(OWNER_NOREPLY, WORK)])).toEqual(["aaaaaaa: committer email is not the owner's noreply address"]);
  });

  it('never prints the rejected address (the CI log is public)', () => {
    expect(evaluateEmails([commit(WORK)]).join('\n')).not.toContain(WORK);
  });

  it('accepts GitHub as committer of a web squash merge, but never as author', () => {
    expect(evaluateEmails([commit(OWNER_NOREPLY, GITHUB_WEB_COMMITTER)])).toEqual([]);
    expect(evaluateEmails([commit(GITHUB_WEB_COMMITTER, OWNER_NOREPLY)])).toHaveLength(1);
  });

  it('accepts Dependabot commits', () => {
    expect(evaluateEmails([commit(BOT_AUTHORS[0])])).toEqual([]);
  });

  it('reports each bad commit in a multi-commit range', () => {
    const problems = evaluateEmails([commit(OWNER_NOREPLY, OWNER_NOREPLY, '1'.repeat(40)), commit(WORK, OWNER_NOREPLY, '2'.repeat(40))]);
    expect(problems).toEqual(["2222222: author email is not the owner's noreply address"]);
  });
});

describe('parseLog', () => {
  it('reads the log format, lower-cases emails and skips blank lines', () => {
    const line = ['b'.repeat(40), ' Owner@Example.com', 'X@Y.com '].join('\x1f');
    expect(parseLog(`${line}\n\n`)).toEqual([{ sha: 'b'.repeat(40), author: 'owner@example.com', committer: 'x@y.com' }]);
    expect(LOG_FORMAT).toBe('%H%x1f%ae%x1f%ce');
  });

  it('returns nothing for empty output', () => {
    expect(parseLog('')).toEqual([]);
  });
});

describe('rangeArgs', () => {
  it('uses base..head for a normal range', () => {
    expect(rangeArgs('abc', 'def')).toEqual(['abc..def']);
  });

  it('checks everything reachable from head when the base is missing or all zeros (first push)', () => {
    expect(rangeArgs(undefined, 'def')).toEqual(['def']);
    expect(rangeArgs('', 'def')).toEqual(['def']);
    expect(rangeArgs('0'.repeat(40), 'def')).toEqual(['def']);
  });

  it('requires a head', () => {
    expect(() => rangeArgs('abc', '')).toThrow(/RANGE_HEAD/);
  });
});
