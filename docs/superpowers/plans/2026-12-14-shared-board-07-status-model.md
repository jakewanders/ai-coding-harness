# Status Model Implementation Plan (plan 7 of 11)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each unit has a recorded status the board can read without re-running the router: working, waiting, needs attention or shipped, plus two states that depend on the clock (waiting a long time, stale).

**Architecture:** Two pure functions. `computeStatus` runs when the owner writes and yields one of four base states, saved in `status.json`. `applyClock` runs when the board reads and escalates by age and by claim staleness. Project metadata comes from a small `project.yaml`.

**Tech Stack:** TypeScript (Node 22), zod 4, yaml, vitest.

**Spec:** `docs/superpowers/specs/2026-12-14-shared-board-design.md` ("Status model").

## Global Constraints

- TypeScript ESM on Node 22; relative imports end in `.js`; zod 4; tests under `test/` mirror `src/`.
- Tests are hermetic (`test/setup.ts`); time is always passed in as a `Date`.
- No network calls other than git. The harness holds no tokens.
- Done means `npm test`, `npm run typecheck`, `npm run build`, `npm run check:dist` pass with `dist/` committed.
- Settled values: stale after 4 hours, orange (`waiting_long`) after 24 hours waiting, red (`attention`) after 48 hours waiting or on a failed gate or a `not_ready` review. Precedence, most urgent first: attention, stale, waiting_long, waiting, working; shipped is terminal.

## Review Focus

- A unit blocked on a question and then answered goes back to working (the status is rewritten after the answer is folded).
- A shipped unit with an old claim is never stale or escalated.
- A unit with no claim is never stale (it shows no owner, not a stale one).
- `writeStatus` rewrites the file only when state, since or reason changed (no churn in git).
- A missing or corrupt `status.json` reads as null; a corrupt `project.yaml` falls back to defaults.

---

### Task 1: Pure status functions

**Files:**
- Create: `src/status/model.ts`
- Test: `test/status/model.test.ts`

**Interfaces:**
- Consumes: `UnitState`, `Report` (`src/store/state.ts`); `Route` (`src/conductor/route.ts`); `ClaimRecord`, `isStale` (plans 3 and 4); `StoreConfig` (plan 1).
- Produces: `type BaseStatus = 'working' | 'waiting' | 'attention' | 'shipped'`; `type StatusKind = BaseStatus | 'waiting_long' | 'stale'`; `interface StatusRecord { state: StatusKind; since: string; reason: string }`; `interface Thresholds { stale_after_ms: number; waiting_long_after_ms: number; attention_after_ms: number }`; `thresholdsFrom(store: StoreConfig | undefined): Thresholds` (hours to milliseconds, with the settled defaults); `computeStatus(input: { state: UnitState; route: Route; now: Date }): StatusRecord` returning a base state; `applyClock(rec: StatusRecord, claim: ClaimRecord | null, now: Date, th: Thresholds): StatusRecord`.

`computeStatus` rules, in order: `route.decision === 'done'` gives `shipped` (since: latest report time, else `updated_at`); a latest current-stage report with outcome `failed`, or `state.reviews[state.cycle] === 'not_ready'`, gives `attention` with reason `<stage> failed: <summary>` or `review not ready`; `route.decision === 'blocked'` gives `waiting` with reason `route.questions[0]` and since the latest report time; otherwise `working` with since the start of the open timer, else `updated_at`. `applyClock` rules: `shipped` and `attention` pass through; `waiting` older than `attention_after_ms` becomes `attention`; then a claim that `isStale` becomes `stale` (since: the claim's `last_seen`, reason `owner quiet since <iso>`); then `waiting` older than `waiting_long_after_ms` becomes `waiting_long`; no claim never becomes stale.

- [ ] **Step 1: Write the failing tests** with fixed `now`, one test per rule and per precedence pair, with exact `state` assertions: blocked 1 hour is `waiting`; 25 hours is `waiting_long`; 49 hours is `attention`; a failed report is `attention` at once; a `not_ready` verdict is `attention`; a working unit with a claim last seen 5 hours ago is `stale`, at 3 hours is `working`; a waiting unit with a stale claim and 5 hours of waiting is `stale`; shipped with a stale claim stays `shipped`; no claim stays `working`; `thresholdsFrom(undefined)` equals the settled defaults and a config override of `stale_after_hours: 2` gives 7,200,000.
- [ ] **Step 2: Run** `npx vitest run test/status/model.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the functions above.
- [ ] **Step 4: Run** the test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(status): pure status model with clock escalation`.

### Task 2: status.json and project.yaml

**Files:**
- Create: `src/store/status.ts`, `src/store/project.ts`
- Test: `test/store/status.test.ts`, `test/store/project.test.ts`

**Interfaces:**
- Produces: `readStatus(dir: string): StatusRecord | null`, `writeStatus(dir: string, rec: StatusRecord): boolean` (returns whether the file changed; writes `<dir>/status.json`); `interface ProjectMeta { name: string; group: string | null; owner: string | null }` and `readProject(vault: string, namespace: string): ProjectMeta` reading `<vault>/<namespace>/project.yaml` (default `name` is the last path segment of the namespace, `group` and `owner` null).

- [ ] **Step 1: Write the failing tests**: write then read round trip; an identical second write returns false and leaves the mtime untouched; a changed `reason` returns true; corrupt JSON reads as null; `readProject` with no file gives the defaults for `github.com/acme/site-launch` (name `site-launch`); a file with `name`, `group`, `owner` is honored; invalid YAML falls back to defaults.
- [ ] **Step 2: Run** both. Expected: FAIL.
- [ ] **Step 3: Implement** both (use the `yaml` package already in the project).
- [ ] **Step 4: Run** both. Expected: PASS.
- [ ] **Step 5: Commit** `feat(store): status.json and project.yaml readers`.

### Task 3: Write status after owner calls

**Files:**
- Create: `src/status/refresh.ts`
- Modify: `src/registry/hooks.ts` (`afterAction`), `src/tools/unit.ts` (extract a shared `routeFor(ctx: ToolContext, state: UnitState): Route` from the `route` handler's mode, browser-capability and `routeNext` calls, and use it in both places)
- Test: `test/status/refresh.test.ts`

**Interfaces:**
- Consumes: `computeStatus` (task 1), `writeStatus` (task 2), `routeFor` (this task), `loadUnit` (`src/store/units.ts`).
- Produces: `refreshStatus(ctx: ToolContext, unitId: string): boolean`. `afterAction` calls it after every successful non-`read` action that names a unit the caller owns, and after a folded inbox in `beforeAction` (plan 6), so the status reflects answers.

- [ ] **Step 1: Write the failing tests**: starting a unit writes `status.json` with `working`; a `unit report` with outcome `blocked` then makes it `waiting` with the question as the reason; answering through the inbox and the owner's next call returns it to `working`; reporting `done` at `wrap_up` makes it `shipped`; a read action writes nothing; a non-owner's action never rewrites the owner's `status.json`.
- [ ] **Step 2: Run** it. Expected: FAIL.
- [ ] **Step 3: Implement** `refreshStatus`, `routeFor` and the hook call.
- [ ] **Step 4: Run** it, then `npm test`. Expected: PASS.
- [ ] **Step 5: Build and verify**: `npm run typecheck && npm run build && npm run check:dist && npm test`. Commit `feat(status): record status on every owner write` with `dist/`.
