# Actor Identity and Claims Implementation Plan (plan 3 of 11)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every unit has one owner. Starting a unit claims it, and the push race on a shared state repo decides who wins. Only the owner can write a unit's records.

**Architecture:** An actor is the git identity plus a session suffix. `claim.json` sits in the unit directory. A `beforeAction` hook that `dispatch` calls refuses `owner_only` actions from anyone else. The machine-specific worktree path moves out of the shared `state.json` into a local `local.json`.

**Tech Stack:** TypeScript (Node 22), zod 4, vitest, git CLI.

**Spec:** `docs/superpowers/specs/2026-12-14-shared-board-design.md` ("Actor identity", "Claims and ownership", "What is shared, and what stays local").

## Global Constraints

- TypeScript ESM on Node 22; relative imports end in `.js`; zod 4; tests under `test/` mirror `src/`.
- Tests are hermetic (`test/setup.ts`); two actors in a test are two `makeCtx` values with their own `vault` clone, project checkout and git identity (`git config user.email` in the checkout).
- No network calls other than git. The harness holds no tokens.
- Done means `npm test`, `npm run typecheck`, `npm run build`, `npm run check:dist` pass with `dist/` committed.
- A claim belongs to the git identity (lowercased email, else name), not the session suffix. Units with no claim are adopted by the first writer. With no remote nothing is pushed.

## Review Focus

- Two actors start the same unit id at the same moment: exactly one wins; the loser has no stray commit, no half-written unit directory, and a message naming the winner.
- The same git user restarts (new suffix): keeps the claim, and the claim records the new suffix.
- `git config user.email` is unset: the key falls back to the name, and to `unknown` when both are unset; never a crash.
- A unit created before this change (no `claim.json`, `worktree` inside `state.json`) still loads, and its first write adopts it.
- `claim.json` is corrupt or truncated: treated as no claim, not a crash.

---

### Task 1: Actor identity

**Files:**
- Create: `src/actor/identity.ts`
- Test: `test/actor/identity.test.ts`

**Interfaces:**
- Produces: `interface Actor { key: string; name: string; email: string | null; suffix: string; display: string }` and `resolveActor(ctx: ToolContext): Actor`. `key` is the lowercased email, else the lowercased name, else `unknown`. `suffix` is `ctx.env.HARNESS_ACTOR` when set, else a random 4-character id fixed for the life of the process. `display` is `${name}/${suffix}`. Identity is read with `git config` in `ctx.cwd`.

- [ ] **Step 1: Write the failing test.** Names and assertions: `email is the key, lowercased` (`Jake@Example.com` gives `jake@example.com`); `HARNESS_ACTOR sets the suffix and display` (`display === 'Jake/session-2'`); `suffix is stable across calls in one process`; `two suffixes, same key`; `no email falls back to name`; `nothing configured gives unknown`.
- [ ] **Step 2: Run** `npx vitest run test/actor/identity.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `resolveActor` with the `git()` helper from `src/git/exec.ts`.
- [ ] **Step 4: Run** the test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(actor): resolve the acting git identity`.

### Task 2: Local record and shared state split

**Files:**
- Create: `src/store/local.ts`
- Modify: `src/store/state.ts` (`readState`, `writeState`)
- Test: `test/store/local.test.ts`, update `test/store/state.test.ts`

**Interfaces:**
- Produces: `interface LocalRecord { worktree: string | null; heartbeat_at: string | null }`, `readLocal(dir: string): LocalRecord` (defaults when the file is absent or corrupt), `writeLocal(dir: string, rec: LocalRecord): void` (writes `<dir>/local.json`).
- Changed behavior: `writeState` writes `worktree: null` into `state.json` and the real path (home-relative, as today) into `local.json`. `readState` takes `worktree` from `local.json` when present, else from `state.json` (so older units keep working).

- [ ] **Step 1: Write the failing tests.** `local.test.ts`: round trip; corrupt JSON gives defaults. `state.test.ts` additions: after `writeState` with a worktree, the raw `state.json` has `worktree: null` and `readState` still returns the path; a hand-written legacy `state.json` with a worktree still reads it. Update any existing state test that asserts the old on-disk shape.
- [ ] **Step 2: Run** both. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run test/store`, then `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(store): keep the machine-specific worktree path in local.json`.

### Task 3: Claim records and ownership check

**Files:**
- Create: `src/store/claim.ts`, `src/registry/hooks.ts`
- Modify: `src/registry/tools.ts` (`dispatch` calls `beforeAction`), `src/sync/wrap.ts` (use `resolveActor(ctx).display` as the commit actor; drop `unit.start` from `COMMIT_TRIGGERS`, since start publishes its own claim)
- Test: `test/store/claim.test.ts`, `test/registry/ownership.test.ts`

**Interfaces:**
- Consumes: `resolveActor` (task 1), `readLocal`/`writeLocal` (task 2), `resolveUnit(ctx, id?)` (`src/store/units.ts`), `fail` (`src/registry/tools.ts`).
- Produces in `src/store/claim.ts`:
  - `interface ClaimRecord { actor_key: string; actor_display: string; claimed_at: string; last_seen: string }`
  - `readClaim(dir: string): ClaimRecord | null` (null when absent or corrupt), `writeClaim(dir: string, c: ClaimRecord): void`
  - `type ClaimOutcome = { ok: true; claim: ClaimRecord; adopted: boolean } | { ok: false; owner: ClaimRecord }`
  - `claimUnit(ctx: ToolContext, dir: string): ClaimOutcome`: no claim writes one for the caller (`adopted: true`); same `actor_key` keeps the claim and refreshes `actor_display`; a different key returns `ok: false` with the owner.
  - `ownershipError(ctx: ToolContext, unitDir: string): string | null`: null for the owner; adopts an unclaimed unit and returns null; otherwise a message like `SIT-12 is owned by jake/session-2 (last seen 2026-12-14T10:00:00Z); ask them, or take it over once it is stale`.
- Produces in `src/registry/hooks.ts`: `beforeAction(t: ToolDef, name: string, input: Record<string, unknown>, ctx: ToolContext): ToolResult | null`. For an `owner_only` action it resolves the unit and returns `fail(ownershipError(...))` when not the owner; null otherwise, and null when the unit does not exist (the handler reports that).

- [ ] **Step 1: Write the failing tests.** `claim.test.ts`: `claimUnit` on a bare dir writes the claim; same key different suffix keeps `claimed_at` and updates `actor_display`; different key is `ok: false` naming the owner; a corrupt `claim.json` reads as null. `ownership.test.ts`: `evidence record` by a non-owner is refused with the owner's display in the message and writes nothing; the owner's call proceeds; an unclaimed legacy unit is adopted by the first `owner_only` caller; a `read` action by a non-owner works.
- [ ] **Step 2: Run** both. Expected: FAIL.
- [ ] **Step 3: Implement** the claim module, the hook, and the `dispatch` call (type-only imports to avoid a cycle).
- [ ] **Step 4: Run** both, then `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(claims): claim.json and owner-only enforcement`.

### Task 4: Claim on start, and the push race

**Files:**
- Modify: `src/store/claim.ts` (add `publishClaim`), `src/tools/unit.ts` (`start`)
- Test: `test/tools/unit-start-race.test.ts`

**Interfaces:**
- Consumes: `commitAndPush`, `commitPaths`, `pullVault`, `hasRemote` (plan 1); `git()` (`src/git/exec.ts`).
- Produces: `publishClaim(ctx: ToolContext, unitDir: string, message: string): { ok: true; detail: string } | { ok: false; owner: ClaimRecord | null; detail: string }`. No remote: `ok: true`. Otherwise it commits the unit directory only (`commitPaths` with that path) and pushes. If the push is rejected and the rebase conflicts, it resets the vault with `git reset --hard HEAD~1` (the claim commit is the only local commit because the caller flushed earlier work first), pulls, reads the winner's `claim.json`, and returns `ok: false`. If offline it returns `ok: true` with a `detail` saying the claim is local and not yet shared.

`unit start` change: after `ensureUnitDir` and the first `writeState`, call `claimUnit` then `publishClaim` with `formatCommitMessage({ unit: id, what: 'claimed', actor: display })`. Before creating anything, flush earlier pending work with `commitAndPush`, and if the pull shows the unit already exists, fail with `unit "<id>" already exists; owned by <display>`. When `publishClaim` loses, return `fail("unit start: <id> was claimed by <display> first")` and leave no local unit directory.

- [ ] **Step 1: Write the failing test** `unit-start-race.test.ts` with two clones of one bare remote and two actors: `the first start wins and the second is refused naming it`; `the loser has no unit directory, a clean tree, and HEAD equals the remote`; `a different unit id starts fine for the second actor`; `no remote: start claims locally and pushes nothing`; `offline start succeeds locally and says so`.
- [ ] **Step 2: Run** it. Expected: FAIL.
- [ ] **Step 3: Implement** `publishClaim` and the `start` changes.
- [ ] **Step 4: Run** it, then `npm test`. Expected: PASS.
- [ ] **Step 5: Build and verify**: `npm run typecheck && npm run build && npm run check:dist && npm test`. Commit `feat(claims): unit start claims through the push race` with `dist/`.
