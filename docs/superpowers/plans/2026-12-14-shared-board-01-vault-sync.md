# Vault Sync Module Implementation Plan (plan 1 of 11)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A tested module that keeps the vault in step with a shared git remote: pull, commit, push with retry, offline fallback. Nothing calls it yet.

**Architecture:** Small synchronous functions over the existing `git()` helper (`src/git/exec.ts`), each returning a `SyncResult` instead of throwing. A lost push race does a pull-rebase and retries; a real conflict aborts the rebase and reports the files. The shared/local file split is a `.gitignore` the module writes into the vault.

**Tech Stack:** TypeScript (Node 22), vitest, git CLI.

**Spec:** `docs/superpowers/specs/2026-12-14-shared-board-design.md` (sections "Vault as a shared repo", "What is shared, and what stays local").

## Global Constraints

- TypeScript ESM on Node 22; relative imports end in `.js`; zod 4; tests under `test/` mirror `src/`.
- Tests are hermetic: `test/setup.ts` points `HARNESS_HOME`, `HARNESS_VAULT`, `HARNESS_CONFIG` at temp dirs. Use `makeRepo`/`runGit` (`test/helpers/git.ts`) and `makeTmpDir`.
- No network calls other than git itself. No tokens.
- Done means `npm test`, `npm run typecheck`, `npm run build` and `npm run check:dist` pass, with the rebuilt `dist/` committed.
- Settled values: pull throttle 30 seconds, heartbeat 60 minutes, stale after 4 hours, orange after 24 hours, red after 48 hours, `share_source` true.

## Review Focus

- First push from a freshly initialized vault to an empty remote (no upstream yet) must succeed and set the upstream.
- Default branch is not `main` (use the current branch, never a hard-coded name).
- The vault has no `user.name` / `user.email` configured: commits must still work with a fallback identity.
- Local uncommitted changes exist when pulling: they are kept (autostash), not lost and not a failure.
- Push retries run out (remote keeps moving): a clear `SyncResult` with `ok: false`, not an exception.

---

### Task 1: Store config keys

**Files:**
- Modify: `src/config/schema.ts` (the `StoreSchema` at line 18), `src/config/defaults.ts` (line 6)
- Test: `test/config/store-keys.test.ts`

**Interfaces:**
- Produces: `StoreSchema` accepts, all optional and strict: `share_source: boolean`, `stale_after_hours`, `heartbeat_minutes`, `pull_throttle_seconds`, `waiting_long_hours`, `attention_hours` (each a positive number). `export type StoreConfig = NonNullable<HarnessConfig['store']>` in `schema.ts`. `DEFAULTS.store` carries the settled values above.

- [ ] **Step 1: Write the failing test** `test/config/store-keys.test.ts`: `loadConfig` (as in `test/config/load.test.ts`) with a user config `store: { stale_after_hours: 2 }` gives `stale_after_hours === 2` and `heartbeat_minutes === 60`, `pull_throttle_seconds === 30`, `waiting_long_hours === 24`, `attention_hours === 48`, `share_source === true`; a non-positive value is a config error; an unknown `store` key is still a config error.
- [ ] **Step 2: Run** `npx vitest run test/config/store-keys.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the schema keys and the defaults, following how `DEFAULTS.store` is merged today.
- [ ] **Step 4: Run** the test. Expected: PASS. Then `npx vitest run test/config` to confirm nothing else moved.
- [ ] **Step 5: Commit** `feat(config): store keys for sharing, stale and escalation thresholds`.

### Task 2: Shared/local split and commit message

**Files:**
- Create: `src/sync/share.ts`, `src/sync/message.ts`
- Test: `test/sync/share.test.ts`, `test/sync/message.test.ts`

**Interfaces:**
- Produces: `ensureSharedIgnore(vault: string, opts?: { shareSource?: boolean }): void` writes `<vault>/.gitignore` idempotently. Always ignores `**/units/*/runs/`, `**/units/*/drafts/`, `**/units/*/local.json`, and `/index/` (the derived recall index). With `shareSource: false` it also ignores `**/units/*/source.md` and `**/units/*/reviews/`. Re-running with a different option rewrites the managed block and leaves any other lines in the file alone.
- Produces: `export interface CommitEvent { unit: string; what: string; actor: string }` and `formatCommitMessage(e: CommitEvent): string` returning `${unit} ${what} by ${actor}` (for example `SIT-12 build→review by jake/session-2`).

- [ ] **Step 1: Write the failing tests.** `share.test.ts`: the default file contains the four patterns and not `source.md`; `shareSource: false` adds the two extra; calling twice yields identical bytes; a pre-existing unrelated line survives; toggling the option removes the extra lines. A real check: in a temp git repo, a file under `units/x/runs/log.txt` is not added by `git add -A` while `units/x/state.json` is. `message.test.ts`: the exact string above, and a unit id containing a dash round-trips unchanged.
- [ ] **Step 2: Run** both files. Expected: FAIL (modules missing).
- [ ] **Step 3: Implement** both. The managed block is delimited by `# harness:begin` / `# harness:end` comment lines.
- [ ] **Step 4: Run** both files. Expected: PASS.
- [ ] **Step 5: Commit** `feat(sync): shared/local ignore rules and commit message format`.

### Task 3: Git operations

**Files:**
- Create: `src/sync/git.ts`
- Test: `test/sync/git.test.ts`

**Interfaces:**
- Consumes: `git(args: string[], cwd: string): { ok: boolean; stdout: string; stderr: string }` from `src/git/exec.ts`.
- Produces (all in `src/sync/git.ts`):
  - `interface SyncResult { ok: boolean; pulled: boolean; pushed: boolean; offline: boolean; message: string }`
  - `hasRemote(vault: string): boolean` (an `origin` remote exists)
  - `cloneVault(url: string, dest: string): SyncResult`
  - `pullVault(vault: string, opts?: { force?: boolean; throttleMs?: number; now?: () => Date }): SyncResult`: no remote returns `ok: true` with everything false; `git pull --rebase --autostash`; skipped when the last pull (a timestamp in `<vault>/.git/harness-sync.json`) is younger than `throttleMs` unless `force`; a network failure is `ok: true, offline: true` with a message that says the local copy is stale; a conflict is `ok: false` with the conflicting file names and the rebase aborted.
  - `commitPaths(vault: string, message: string, paths?: string[]): { committed: boolean; sha: string | null }`: stages `paths` (or everything), commits only when something is staged, uses `-c user.name=harness -c user.email=harness@localhost` only when no identity is configured.
  - `pushVault(vault: string, opts?: { maxRetries?: number }): SyncResult`: pushes the current branch, setting upstream when absent; on a non-fast-forward rejection it pulls with rebase and retries up to `maxRetries` (default 5); pushes any earlier unpushed commits too.
  - `commitAndPush(vault: string, message: string, opts?: { maxRetries?: number; paths?: string[] }): SyncResult`: commit then push; with no remote it only commits.

- [ ] **Step 1: Write the failing tests** in `test/sync/git.test.ts`, building two clones of one bare remote with `makeRepo({}, { remote: true })` plus `runGit(['clone', …])`. Test names and assertions:
  - `no remote is a no-op`: every flag false, `ok` true.
  - `a commit in clone A is visible in clone B after pullVault`.
  - `two clones pushing different files both succeed` (A pushes, B commits and pushes: B's push is rejected, retried after rebase, and both files end up on the remote).
  - `same-file conflict reports the file and leaves a clean tree`: `ok` false, message names the file, `git status --porcelain` empty, no rebase in progress.
  - `offline pull continues`: remote path removed gives `ok` true, `offline` true, message contains `stale`.
  - `offline push keeps the commit local`: `ok` false, `offline` true; after the remote is restored a second `pushVault` pushes it.
  - `throttle`: a second `pullVault` inside `throttleMs` returns `pulled: false`; with `force: true` it pulls.
  - `first push to an empty remote sets upstream`.
  - `non-main default branch works`.
  - `commit works with no identity configured`.
  - `retries exhausted`: with `maxRetries: 0` and a moving remote, `ok` false with a message, no throw.
  - `cloneVault` clones a URL into a new directory and `hasRemote` is then true.
- [ ] **Step 2: Run** `npx vitest run test/sync/git.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the functions above. Treat the "couldn't find remote ref" error of an empty remote as success for pull.
- [ ] **Step 4: Run** the file until every test passes, then the full suite.
- [ ] **Step 5: Build and verify**: `npm run typecheck && npm run build && npm run check:dist && npm test`. Commit `feat(sync): vault git operations with retry and offline fallback` with `dist/`.
