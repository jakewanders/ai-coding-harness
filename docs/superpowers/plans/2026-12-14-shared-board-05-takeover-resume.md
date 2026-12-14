# Takeover and Resume Implementation Plan (plan 5 of 11)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Another person can take over a unit whose owner has gone quiet or released it, and pick up the work on their own machine.

**Architecture:** Takeover rewrites the claim and publishes it through the same push race as `unit start` (`publishClaim`). Resume is separate and local: it fetches the unit's branch in the project checkout and creates a worktree from it, recording the path in `local.json`. If the branch was never pushed, resume refuses with instructions.

**Tech Stack:** TypeScript (Node 22), zod 4, vitest, git worktrees.

**Spec:** `docs/superpowers/specs/2026-12-14-shared-board-design.md` ("Claims and ownership": takeover bullet).

## Global Constraints

- TypeScript ESM on Node 22; relative imports end in `.js`; zod 4; tests under `test/` mirror `src/`.
- Tests are hermetic (`test/setup.ts`); a second machine is a second `makeCtx` with its own vault clone and project checkout cloned from one bare remote.
- No network calls other than git. The harness holds no tokens.
- Done means `npm test`, `npm run typecheck`, `npm run build`, `npm run check:dist` pass with `dist/` committed.
- A previous worktree path is never trusted across machines. Takeover is allowed only for an unclaimed, released or stale unit (stale after `store.stale_after_hours`, default 4).

## Review Focus

- The previous owner comes back and writes after a takeover: refused naming the new owner.
- Two actors take over the same stale unit at once: exactly one wins; the other is told who.
- Takeover of a unit whose owner is active: refused with the owner's name and last-seen time.
- Resume when the branch is not on the remote: the refusal text is exactly the one below, and nothing is created.
- Resume when the unit has no branch yet (still at define): succeeds with nothing to do.

---

### Task 1: Takeover

**Files:**
- Create: `src/store/takeover.ts`
- Modify: `src/tools/unit.ts` (action `takeover`)
- Test: `test/store/takeover.test.ts`

**Interfaces:**
- Consumes: `readClaim`, `writeClaim`, `claimUnit`, `publishClaim`, `isStale` (plans 3 and 4); `resolveActor` (plan 3); `appendHistory` (`src/store/state.ts`).
- Produces: `takeoverUnit(ctx: ToolContext, unitDir: string): { ok: true; previous: ClaimRecord | null } | { ok: false; reason: string }`. Refuses an active owner with `owned by <display>, last seen <iso>; takeover is only for stale or released units`. On success it writes the new claim, appends history `taken over from <previous display or "no one"> by <display>`, and calls `publishClaim` with message `<id> taken over by <display>`; a lost race returns `ok: false` naming the winner. Produces action `unit takeover { id }` with access `mutate` (a non-owner calls it, so it is not `owner_only`). It publishes its own commit, so it is not in `COMMIT_TRIGGERS`.

- [ ] **Step 1: Write the failing tests** (two clones, fake `now`): `a stale claim can be taken over and the history says so`; `an active owner is refused with name and last seen`; `an unclaimed unit can be taken over`; `two simultaneous takeovers: one wins, the other names it` (second actor's vault is clean and equals the remote); `after takeover the old owner's owner_only call is refused naming the new owner`; `taking over your own unit is a no-op ok`.
- [ ] **Step 2: Run** `npx vitest run test/store/takeover.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `takeoverUnit` and the action.
- [ ] **Step 4: Run** the test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(claims): take over a stale or released unit`.

### Task 2: Resume

**Files:**
- Modify: `src/store/takeover.ts`, `src/tools/unit.ts` (action `resume`)
- Test: `test/store/resume.test.ts`

**Interfaces:**
- Consumes: `addWorktree`, `worktreePathFor`, `refExists` (`src/git/worktree.ts`); `gitRoot`, `git` (`src/git/exec.ts`); `readLocal`, `writeLocal` (plan 3); `loadUnit` (`src/store/units.ts`).
- Produces: `resumeUnit(ctx: ToolContext, id: string): ToolResult` and action `unit resume { id }` with access `owner_only`. With `state.branch` null: ok, "nothing to resume yet". Otherwise: `git fetch origin <branch>` in the project checkout; if `origin/<branch>` does not exist, `fail` with exactly `branch <branch> is not pushed; ask the previous owner to push it, or restart the unit from define`. If a worktree recorded in `local.json` still exists, ok with no change. Otherwise `addWorktree(root, worktreePathFor(root, id), branch, 'origin/<branch>')` and `writeLocal` with the new path. The shared `state.json` keeps `worktree: null`.

- [ ] **Step 1: Write the failing tests** (project repo with a bare remote, a unit with a branch): `resume with a pushed branch creates a worktree on that branch and records its path only in local.json`; `resume with an unpushed branch returns the exact refusal and creates nothing`; `resume with no branch is a no-op ok`; `resume twice does not create a second worktree`; `resume by a non-owner is refused`.
- [ ] **Step 2: Run** `npx vitest run test/store/resume.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `resumeUnit` and the action.
- [ ] **Step 4: Run** it, then `npm test`. Expected: PASS.
- [ ] **Step 5: Build and verify**: `npm run gen:tools && npm run typecheck && npm run build && npm run check:dist && npm test`. Commit `feat(claims): resume a taken-over unit in a local worktree` with `dist/` and `docs/tools.md`.
