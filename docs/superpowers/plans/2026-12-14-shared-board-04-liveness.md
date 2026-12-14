# Liveness and Claim Commands Implementation Plan (plan 4 of 11)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A claim shows whether its owner is still around. A long build with no stage change does not look abandoned, and an owner can release or reassign a unit.

**Architecture:** Every call by the owner refreshes `last_seen` in the local `claim.json` for free. A heartbeat commit pushes it at most once per hour per active unit. `isStale` is a pure function over the claim and a threshold. Release and reassign are two new `unit` actions.

**Tech Stack:** TypeScript (Node 22), zod 4, vitest.

**Spec:** `docs/superpowers/specs/2026-12-14-shared-board-design.md` ("Claims and ownership": liveness bullet).

## Global Constraints

- TypeScript ESM on Node 22; relative imports end in `.js`; zod 4; tests under `test/` mirror `src/`.
- Tests are hermetic (`test/setup.ts`); fake time with the `now` fields on `ToolContext` and function parameters, never real sleeps.
- No network calls other than git. The harness holds no tokens.
- Done means `npm test`, `npm run typecheck`, `npm run build`, `npm run check:dist` pass with `dist/` committed.
- Settled values: stale after 4 hours (`store.stale_after_hours`), heartbeat at most every 60 minutes (`store.heartbeat_minutes`).

## Review Focus

- A `last_seen` in the future (clock skew) is not stale and does not crash.
- A non-owner's calls never refresh someone else's `last_seen`.
- Many calls inside one hour produce at most one heartbeat commit; a call after an hour of silence produces exactly one.
- A corrupt `claim.json` during `touchClaim` is ignored, not rewritten.
- `unit release` and `unit reassign` by a non-owner are refused naming the owner; `reassign` to the current owner is a no-op.

---

### Task 1: Pure liveness helpers

**Files:**
- Modify: `src/store/claim.ts`
- Test: `test/store/liveness.test.ts`

**Interfaces:**
- Consumes: `ClaimRecord`, `readClaim`, `writeClaim` (plan 3); `readLocal`/`writeLocal` (plan 3).
- Produces: `isStale(claim: ClaimRecord, now: Date, staleAfterMs: number): boolean` (false when `last_seen` is in the future); `heartbeatDue(heartbeatAt: string | null, now: Date, heartbeatMs: number): boolean` (true when null or older than `heartbeatMs`); `touchClaim(dir: string, actorKey: string, now: Date): ClaimRecord | null` (updates `last_seen` only when the claim's `actor_key` equals `actorKey`; returns the claim, or null when absent, corrupt or not the caller's).

- [ ] **Step 1: Write the failing tests** with fixed dates: exactly at the threshold is not stale, one millisecond past is; future `last_seen` is not stale; `heartbeatDue(null, …)` is true; just under `heartbeatMs` is false; `touchClaim` by the owner moves `last_seen`, by another key leaves the file byte-identical, on a corrupt file returns null and leaves it untouched.
- [ ] **Step 2: Run** `npx vitest run test/store/liveness.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the three functions.
- [ ] **Step 4: Run** the test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(claims): staleness and heartbeat helpers`.

### Task 2: Refresh after calls, heartbeat commits

**Files:**
- Modify: `src/registry/hooks.ts` (add `afterAction`), `src/registry/tools.ts` (`dispatch` calls it), `src/sync/wrap.ts`
- Test: `test/sync/heartbeat.test.ts`

**Interfaces:**
- Consumes: `touchClaim`, `heartbeatDue` (task 1), `resolveActor` (plan 3), `commitAndPush`, `formatCommitMessage` (plan 1), `readLocal`/`writeLocal` (plan 3).
- Produces: `afterAction(t: ToolDef, name: string, input: Record<string, unknown>, ctx: ToolContext, result: ToolResult): void`. After any non-`read` action on a unit the caller owns, it calls `touchClaim`. In `syncedDispatch`, after a call on an owned unit, if no trigger commit happened and `heartbeatDue(local.heartbeat_at, now, store.heartbeat_minutes)`, it runs `commitAndPush` with message `<id> heartbeat by <display>`. Any commit and push for a unit (trigger or heartbeat) sets `heartbeat_at` in that unit's `local.json`.

- [ ] **Step 1: Write the failing tests** (`test/sync/heartbeat.test.ts`, two clones, fake `now`): `owner calls refresh last_seen locally without committing`; `ten calls in under an hour make no heartbeat commit`; `a call after 61 minutes makes exactly one heartbeat commit and the remote sees the newer last_seen`; `a trigger commit resets the heartbeat clock`; `a non-owner read does not touch the owner's last_seen`.
- [ ] **Step 2: Run** it. Expected: FAIL.
- [ ] **Step 3: Implement** `afterAction`, the `dispatch` call, and the heartbeat step in `syncedDispatch`.
- [ ] **Step 4: Run** it, then `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(claims): refresh last_seen on owner calls and push hourly heartbeats`.

### Task 3: Release and reassign

**Files:**
- Modify: `src/tools/unit.ts` (two actions, plus `owner` and `stale` in `status` data), `src/sync/wrap.ts` (add `unit.release` and `unit.reassign` to `COMMIT_TRIGGERS`)
- Test: `test/tools/unit-claim-commands.test.ts`

**Interfaces:**
- Produces: `unit release { id }` (access `owner_only`): removes `claim.json`, appends history `released by <display>`. `unit reassign { id, to }` (access `owner_only`): rewrites the claim with `actor_key` = lowercased `to`, `actor_display` = `to`, `claimed_at` and `last_seen` = now, appends history `reassigned to <to> by <display>`. `unit status` data gains `owner: string | null` (the claim's `actor_display`) and `stale: boolean`.

- [ ] **Step 1: Write the failing tests** for the Review Focus cases above plus: release leaves the unit adoptable by the next writer; after reassign the old owner's `evidence record` is refused naming the new owner; both commands produce a commit whose message names the unit and the actor.
- [ ] **Step 2: Run** it. Expected: FAIL.
- [ ] **Step 3: Implement** the actions.
- [ ] **Step 4: Run** it, then `npm test`. Expected: PASS.
- [ ] **Step 5: Build and verify**: `npm run gen:tools && npm run typecheck && npm run build && npm run check:dist && npm test`. Commit `feat(claims): release and reassign` with `dist/` and `docs/tools.md`.
