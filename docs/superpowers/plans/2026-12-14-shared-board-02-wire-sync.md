# Wire Sync Into Dispatch and Setup Implementation Plan (plan 2 of 11)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every tool call pulls before it runs and commits and pushes at the right moments, with a flag on every action saying whether it reads, mutates, or is owner-only. A user can point the harness at a shared state repo from `setup`.

**Architecture:** `access` becomes part of `ActionDef`. A new `syncedDispatch` wraps `dispatch` (`src/registry/tools.ts`) and `src/server.ts` calls it. A vault with no remote runs the plain `dispatch`, so nothing changes for anyone who has not opted in.

**Tech Stack:** TypeScript (Node 22), zod 4, vitest.

**Spec:** `docs/superpowers/specs/2026-12-14-shared-board-design.md` ("Vault as a shared repo", "Which tool calls pull, commit and are refused").

## Global Constraints

- TypeScript ESM on Node 22; relative imports end in `.js`; zod 4; tests under `test/` mirror `src/`.
- Tests are hermetic (`test/setup.ts`); use `makeCtx` (`test/helpers/ctx.ts`), `makeRepo`/`runGit`, `makeTmpDir`.
- No network calls other than git. The harness holds no tokens.
- Done means `npm test`, `npm run typecheck`, `npm run build`, `npm run check:dist` pass with `dist/` committed. `docs/tools.md` is generated: run `npm run gen:tools` if tool text changes.
- Settled values: pull throttle 30 seconds (`store.pull_throttle_seconds`).

## Review Focus

- No remote configured: zero git commands run during a tool call and behavior is byte-for-byte as before.
- Offline: the tool still works on the local copy and its text says the copy may be stale.
- A push that fails after retries: the tool result is still `ok`, says the change is saved locally and not yet shared, and the next call tries to push again.
- A `read` action never commits, even when the working tree is dirty.
- `setup` tells the user the state repo should be private.

---

### Task 1: Access flag on every action

**Files:**
- Modify: `src/registry/tools.ts` (`ActionDef`, `action()`), every file in `src/tools/` that defines actions
- Test: `test/registry/access.test.ts`

**Interfaces:**
- Produces: `export type Access = 'read' | 'mutate' | 'owner_only'`; `ActionDef` gains a required `access: Access`, so a missing flag fails typecheck.

Classification (the rule: an action whose handler writes to the vault is not `read`; read each handler to confirm):
- `owner_only` (writes records for one unit): `unit` advance, report, route; every `spec` action that writes (record, pin, criteria, related); `analyze` actions that record evidence; `evidence` record and synthesize; `diffaudit` run; `exec` run; `vcs` branch, worktree, commit, cleanup; `pullreq` record and threads; `digest` write and wrapup.
- `mutate`: `unit` start, answer, link; `ledger` add, recheck, close; `recall` reindex.
- `read`: everything else, including `system` actions (they do not touch the vault).

- [ ] **Step 1: Write the failing test.** Iterate `allTools()` and assert every action has an `access` in the three values; assert these exact entries: `unit.status` read, `unit.start` mutate, `unit.advance` owner_only, `evidence.record` owner_only, `ledger.add` mutate, `recall.search` read, `recall.reindex` mutate.
- [ ] **Step 2: Run** `npx vitest run test/registry/access.test.ts`. Expected: FAIL (and `npm run typecheck` fails).
- [ ] **Step 3: Implement**: add the field, then fix every tool file until `npm run typecheck` is clean.
- [ ] **Step 4: Run** the test, then `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(registry): every action declares read, mutate or owner_only`.

### Task 2: Connect a vault to a state repo

**Files:**
- Create: `src/sync/connect.ts`
- Modify: `src/store/vault.ts` (`ensureVault` also writes the shared `.gitignore` via `ensureSharedIgnore`), `src/tools/system.ts` (new action), `src/config/load.ts` only if needed to write the user config
- Test: `test/sync/connect.test.ts`, `test/tools/system-store.test.ts`

**Interfaces:**
- Consumes: `cloneVault`, `hasRemote` (plan 1), `ensureSharedIgnore` (plan 1), `userConfigPath` (`src/config/load.ts`).
- Produces: `connectVault(vault: string, remote: string, opts?: { shareSource?: boolean }): SyncResult` (passes `shareSource` to `ensureSharedIgnore`; `system store` passes `store.share_source` from config) clones into an empty or absent `vault`; if `vault` is already a git repo with no `origin` it adds `origin` and pulls; if `origin` exists with a different URL it fails with both URLs in the message. Produces tool action `system store` (access `mutate`) with params `{ remote: string }` that writes `store.remote` into the user config file (keeping other keys) and calls `connectVault`.

- [ ] **Step 1: Write the failing tests.** `connect.test.ts`: cloning a bare remote with one commit into a new dir yields a `.git` and the commit's file; an existing local-only vault gets `origin` added and its units survive; a different existing `origin` fails and names both URLs; the `.gitignore` from `ensureSharedIgnore` is present afterwards, and with `shareSource: false` it also ignores `source.md` and `reviews/`. `system-store.test.ts`: `system store { remote }` writes `store.remote` to the user config and keeps an unrelated `kits` entry.
- [ ] **Step 2: Run** both. Expected: FAIL.
- [ ] **Step 3: Implement** `connectVault` and the `system store` action.
- [ ] **Step 4: Run** both until green.
- [ ] **Step 5: Commit** `feat(sync): connect a vault to a shared state repo`.

### Task 3: syncedDispatch and server wiring

**Files:**
- Create: `src/sync/wrap.ts`
- Modify: `src/server.ts` (the call to `dispatch` in the `CallToolRequestSchema` handler)
- Test: `test/sync/wrap.test.ts`

**Interfaces:**
- Consumes: `dispatch`, `ToolDef`, `ToolContext`, `ToolResult` (`src/registry/tools.ts`); `pullVault`, `commitAndPush`, `hasRemote` (plan 1); `formatCommitMessage` (plan 1); `loadUnit` (`src/store/units.ts`).
- Produces: `export const COMMIT_TRIGGERS: ReadonlySet<string>` containing `unit.start`, `unit.advance`, `unit.report`, `unit.route`, `unit.answer`, `unit.link`, `ledger.add`, `ledger.recheck`, `ledger.close`, `pullreq.record`, `digest.wrapup`. And `syncedDispatch(t: ToolDef, input: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>`.

Behavior: with no remote, return `dispatch(...)` unchanged. Otherwise pull first (throttled by `ctx.config.config.store.pull_throttle_seconds`, forced for `unit.start`), run `dispatch`; if the result is `ok` and `tool.action` is in `COMMIT_TRIGGERS`, `commitAndPush` with a message from `formatCommitMessage({ unit: <id or ledger entry id>, what: <for unit.advance and unit.route the arrow form "from→to" taken from the stage before and after, otherwise "<tool> <action>">, actor: ctx.env.HARNESS_ACTOR ?? 'unknown' })`. Append one line to the result text when the pull was offline ("state repo unreachable; working from the local copy") or the push did not land ("saved locally, not yet shared"). `read` actions never commit. Plan 3 replaces the `actor` fallback with `resolveActor`.

- [ ] **Step 1: Write the failing tests** in `test/sync/wrap.test.ts` using two vault clones of one bare remote, each in its own `makeCtx({ vault })`: `no remote runs plain dispatch` (vault `.git/` unchanged); `a trigger action commits and pushes` (a unit started in A is present in B after B's next call); `a read action does not commit` (dirty tree stays dirty, no new commit); `non-trigger mutate rides along` (an `evidence record` is committed with the next trigger, not before); `offline` (remote removed: the call succeeds and its text contains "local copy"); `failed push is reported and retried` (remote made read-only: text contains "not yet shared", then restored: the next trigger pushes both commits); `stage move message` (history shows `SIT-1 define→build`).
- [ ] **Step 2: Run** `npx vitest run test/sync/wrap.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `syncedDispatch`, and switch `src/server.ts` to it.
- [ ] **Step 4: Run** the file, then `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(sync): pull before and commit after tool calls when a state repo is configured`.

### Task 4: Doctor health and setup text

**Files:**
- Modify: `src/system/doctor.ts` (the `vault` field of `DoctorReport`), `src/flows/setup.ts` (brief text)
- Test: `test/sync/doctor-sync.test.ts`, existing `test/flows/setup.test.ts`

**Interfaces:**
- Produces: `DoctorReport['vault']` gains `sync: { configured: boolean; last_pull: string | null; ahead: number; behind: number; offline: boolean }`. The `setup` brief gains a step that asks for the state repo URL, calls `system store`, and says the repo should be private.

- [ ] **Step 1: Write the failing test**: a vault with a remote reports `configured: true`, `ahead: 1` after one unpushed commit; one without reports `configured: false`. Extend the setup test to assert the brief contains `system store` and the word `private`.
- [ ] **Step 2: Run** both. Expected: FAIL.
- [ ] **Step 3: Implement** both changes.
- [ ] **Step 4: Run** both, then everything.
- [ ] **Step 5: Build and verify**: `npm run gen:tools && npm run typecheck && npm run build && npm run check:dist && npm test`. Commit `feat(setup): doctor reports sync health; setup asks for the state repo` with `dist/` and `docs/tools.md`.
