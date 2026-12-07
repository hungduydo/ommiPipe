# Contributing

These rules come from the Tech Lead (Kanzo nuoikenh#40, nuoikenh#47) and apply to every code
repository of the project. The process around them (stages, handoff comments) is
`04-process/workflow.md` in the PO repository.

## Work from a Kanzo card

Only pick up cards in Ready (`tag:stage:ready -tag:blocked`). Move the card to `doing` when you
start and to `review` with `stage:code-review` when the pull request is open.

## Branches

`<type>/nuoikenh-<id>-<slug>`, cut from the latest `main`, for example
`feat/nuoikenh-70-monorepo-skeleton`. Types are the Conventional Commit types below.
Never commit to `main` directly.

## Commits

[Conventional Commits](https://www.conventionalcommits.org/) with the card id:

```
feat(api): add /healthz with the database status (nuoikenh#70)
```

Types: `feat`, `fix`, `refactor`, `perf`, `test`, `docs`, `build`, `ci`, `chore`.
The scope is the app or package name (`api`, `worker`, `db`, …) or `repo`.

## Pull requests

- Use the template in `.github/pull_request_template.md`: what and why, the test log including
  edge cases (null/undefined, empty input, invalid types, failures and timeouts), the reason for
  any golden-frame update, and screenshots or stills for visible changes.
- `pnpm lint && pnpm typecheck && pnpm test` pass locally before you ask for review.
- CI (`lint`, `typecheck`, `unit`, `integration`, `build`, `gitleaks`, `commit-emails`, `engine`) is green, then one
  approving review from the TL.
  The TL squash-merges. Never push to `main` directly: `main-guard` fails and alerts on any push that is not a
  merged, green pull request.
- Every merge adds a CHANGELOG entry and bumps the version per [SemVer](https://semver.org/).
- WIP: at most **2 open pull requests** per repository at a time.

## Code

- TypeScript strict, ESM, Node 22. Validate every input from outside (env, HTTP, jobs, LLM
  output) with zod.
- Unit tests (Vitest) next to the code in `test/`; cover the happy path and the edge cases.
- Thresholds and weights are data in `policy_config`, not constants in code (architecture §3).
- No secrets in git: `.env` is ignored; `.env.example` lists the variables with local-only values.

## Public repository

The code repository is public (D40, ADR-020). Everything in it, including old commits, can be read by anyone.

- In this repository, commit with the owner's GitHub noreply address, never a work or personal email:

  ```
  git config user.email 19958470+hungduydo@users.noreply.github.com
  ```

  The `commit-emails` CI check rejects any other author or committer address (GitHub may commit web squash
  merges, and Dependabot its own updates). It never prints the rejected address, since CI logs are public.
- Run `gitleaks git .` before you ask for review, and fix every finding. The `gitleaks` CI check runs the same
  scan on every pull request.
- Nothing private goes in the repository: no business plans, costs, tokens, keys or personal data.
  Business documents stay in the PO repository; secrets go in the SOPS-encrypted `.env` (ADR-012).
- Third-party GitHub Actions are pinned to a full commit SHA with the version as a comment
  (`uses: owner/action@<sha> # v1.2.3`); never a tag or branch.
- Assets (images, sounds, fonts) go in only with a recorded source and a licence that allows public
  redistribution, listed in the PO repository's asset register.
