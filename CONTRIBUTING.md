# Contributing

## Table of contents

- [Accepted](#accepted)
- [Rejected](#rejected)
- [Project structure](#project-structure)
- [Development setup](#development-setup)
- [Running the example app](#running-the-example-app)
- [Code style](#code-style)
- [Testing](#testing)
- [Commit convention](#commit-convention)
- [Before submitting](#before-submitting)
- [PR description template](#pr-description-template)
- [Security](#security)

## Accepted

- Bug fixes with a regression test that fails before the fix and passes after.
- Behaviour changes backed by a link to the official RevenueCat docs page.
- Additions to the client SDK with tests, types, and README updates.
- Dependency updates that close a CVE or unblock a feature. Include
  `npm audit --audit-level=high` output in the PR.
- Documentation fixes verified against the code.

## Rejected

- PRs without tests for a behaviour change or new public method.
- Speculative handling of undocumented RC wire values (no docs citation, no
  captured payload, no SDK source).
- Emojis in source, docs, comments, commits, `CHANGELOG.md`, or PR bodies.
- Breaking API changes without a MINOR version bump. Pre-1.0: MINOR (`0.x`) for
  breaking changes to the documented public surface (removed or renamed client
  SDK exports or README-documented functions, changed method signatures, a
  consumer-visible schema or type change, or a semantic change that produces
  less correct values). PATCH (`0.0.y`) for bug fixes, additive helpers, and
  removing undocumented internal surface no consumer can be relying on
  (component queries with no client wrapper and no README entry, their indexes,
  dead validator fields).
- `console.log` or commented-out code in the diff.
- TODOs without a linked GitHub issue.
- Commit messages that don't follow the convention below.
- `Co-authored-by:` trailers or any attribution to AI systems.
- Force-pushes to branches with review comments.

## Project structure

```
src/
├── client/index.ts      # RevenueCat class: the four public methods
├── component/
│   ├── _generated/      # Written by `npm run build:codegen`. Do not edit.
│   ├── convex.config.ts # Settings and hooks
│   ├── schema.ts        # Tables and validators
│   ├── http.ts          # Webhook: auth, signature, dedup, which customers to read
│   ├── revenuecat.ts    # REST API v2 client: customer in, snapshot out
│   ├── sync.ts          # When to read, saving the answer, retries, hooks
│   ├── lib.ts           # Public functions behind the four methods
│   ├── tables.ts        # Lookups shared by sync.ts, lib.ts and legacy.ts
│   ├── hooks.ts         # Hook arguments
│   ├── legacy.ts        # Upgrade from 0.3. Delete in 0.5.
│   └── crons.ts
└── test.ts              # `register` and `setCustomer` for people's own tests
example/                 # The package used the way an app uses it
```

## Development setup

1. Fork on GitHub.
2. Clone:

   ```bash
   git clone https://github.com/ramonclaudio/convex-revenuecat.git
   cd convex-revenuecat
   ```

3. Branch off `main`:

   ```bash
   git checkout -b fix/sync-retry-after
   ```

4. Install:

   ```bash
   npm install
   ```

   The repo commits `package-lock.json` and CI runs `npm ci`. Use npm locally so
   your install matches CI exactly.

5. Confirm baseline passes:

   ```bash
   npm run validate
   ```

6. Start watch mode:

   ```bash
   npm run dev
   ```

## Running the example app

The repo uses a single root `package.json`, so install and run from the root,
not from `example/`.

```bash
npm install
npm run dev
npm run example
```

## Code style

- TypeScript `strict: true`. No implicit `any`. No `@ts-ignore` without a linked
  issue.
- Every Convex function has `args` and `returns` validators.
- RevenueCat decides access. No event type, date or price check in this repo
  grants or removes it. The only exceptions are the outage grace and the Google
  Play renewal gap.
- `save` and `fail` in `sync.ts` are the only places that write a subscriber.
- Only a complete, successful answer removes access before its expiry.
- `subscribers` changes only when the customer's data does, because every write
  reruns live queries. Bookkeeping goes in `reads`.
- No runtime dependencies.
- Small functions. One concern per function. Early returns.
- Default to zero comments. Comment only when the WHY is non-obvious. Never
  narrate what identifiers already say.
- Delete unused code. No dead exports, dead branches, or commented blocks.
- No emojis in any file you touch.

## Testing

```bash
npm run test
npm run validate
npm run test:live
```

`src/component/component.test.ts` runs the component against a fake RevenueCat.
`src/component/model.test.ts` plays random histories of purchases, webhooks,
outages and crashes, and checks after every step that nobody has the wrong
access. A failure prints its seed. To run more of them, use
`RUNS=2000 DEPTH=3 npx vitest run src/component/model.test.ts`.
`example/convex/revenuecat.test.ts` uses the package the way an app does.
`example/live.mjs` runs the built package on a local Convex backend, which it
downloads the first time (about 54 MB). It needs no Convex account.

A bug fix needs a test that fails without it. Test what a customer or app would
notice (access, hooks, calls to RevenueCat), not internals. If a change affects
webhooks, link the RevenueCat docs page in the PR.

## Commit convention

Format:

```
type(scope): lowercase description under 72 chars, no trailing period
```

**Types**: `feat`, `fix`, `docs`, `refactor`, `perf`, `chore`, `test`, `ci`,
`build`.

**Preferred verbs**: add, fix, extract, drop, rename, move, split, wire, swap.
Avoid `implement`, `utilize`, `leverage`, `enhance`, `streamline`.

**Scopes**: `sync`, `http`, `api`, `schema`, `client`, `hooks`, `legacy`,
`docs`, `readme`, `changelog`, `example`, `test`, `deps`, `build`.

One logical change per commit.

Accepted:

```
fix(sync): keep access while a retry is pending
feat(hooks): pass the store to onAccessChange
docs(readme): correct the webhook path
```

Rejected:

```
Update sync.ts                         (no type, no scope)
feat: add feature                      (unspecified)
fix(sync): Implement refund logic.     (trailing period, banned verb)
feat(hooks): add hooks + fix sync bug  (two concerns)
```

No `Co-authored-by:` trailers. No AI attribution.

## Before submitting

- [ ] `npm run validate` passes (format + test + lint + typecheck).
- [ ] `npm audit --audit-level=high` reports 0 vulnerabilities.
- [ ] Tests added.
- [ ] `CHANGELOG.md` updated under `## [Unreleased]`.
- [ ] `README.md` or `docs/` updated if public API, webhook handling, hook args,
      or configuration options changed.
- [ ] Version impact considered: pre-1.0, MINOR (`0.x`) for breaking changes to
      the documented public surface, PATCH (`0.0.y`) for bug fixes, additive
      helpers, and removing undocumented internal surface (unwrapped component
      queries, their indexes, dead validator fields). "Breaking" means removed
      or renamed documented exports, changed method signatures, a
      consumer-visible schema or type change, or a semantic change that produces
      less correct values than before.
- [ ] No `console.log`, no commented-out code, no unused imports or exports.
- [ ] No TODO without a linked issue (URL or `#123`).
- [ ] No emojis in any file touched.
- [ ] Commits follow the convention. One concern per commit.
- [ ] PR body starts with a verb.
- [ ] PR body cites the RC docs page or SDK source for webhook or enum changes.

## PR description template

```markdown
<one-line summary starting with a verb>

<one-to-three sentences: what changed, why, and any consumer-observable
behaviour change>

<optional: link to the RC docs page or SDK source>

Changes:

- `src/component/sync.ts`: <what was done>
- `src/component/component.test.ts`: <coverage added>
- `README.md`: <doc updates>
- `CHANGELOG.md`: <entry added>

Test plan:

- `npm run validate` passes locally
- Regression test at `src/component/component.test.ts:<line>` fails on main,
  passes on this branch

Breaking change: <only if applicable, describe consumer impact>
```

Test plan is required on every PR. List the exact steps that verified the
change.

## Security

Do not open a public issue or PR for vulnerabilities. See
[`SECURITY.md`](SECURITY.md) for the full policy, including scope, good-faith
research norms, and disclosure timeline.

Two private channels, either works:

1. [GitHub Private Vulnerability Reporting](https://github.com/ramonclaudio/convex-revenuecat/security/advisories/new).
2. Email `security@ramonclaudio.com`.

If you need to discuss a fix in code, open the PR against a private fork and
loop me in on the advisory rather than pushing to a public branch.
