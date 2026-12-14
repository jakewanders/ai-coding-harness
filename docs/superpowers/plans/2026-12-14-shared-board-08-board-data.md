# Board Data Implementation Plan (plan 8 of 11)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A pure collector that reads a (pulled) vault and returns one plain-data model of every project and unit, ready for any renderer.

**Architecture:** `collectBoard(vault, now, opts)` walks every unit in the vault, reads state, claim and status, applies the clock, and groups by project. It never writes, never pulls and never throws on one bad unit; problems are listed in the model. The model is plain JSON-safe data, so the JSON output the spec mentions is just the model itself (the flag that prints it lands in plan 10).

**Tech Stack:** TypeScript (Node 22), vitest.

**Spec:** `docs/superpowers/specs/2026-12-14-shared-board-design.md` ("The board").

## Global Constraints

- TypeScript ESM on Node 22; relative imports end in `.js`; tests under `test/` mirror `src/`.
- Tests are hermetic (`test/setup.ts`); build vault fixtures by writing real `state.json`, `claim.json`, `status.json` files with `createState`/`writeState`/`writeClaim`/`writeStatus`.
- No network calls. The collector does no git at all.
- Done means `npm test`, `npm run typecheck`, `npm run build`, `npm run check:dist` pass with `dist/` committed.
- The person key is the claim's `actor_key` (git email, else name); the board shows `actor_display`'s name part.

## Review Focus

- One unit with a corrupt `state.json` does not break the board: it is skipped and named in `problems`.
- An empty or missing vault returns `projects: []`, not an error.
- A unit with no claim has `owner: null`.
- A unit with no `status.json` (created before this feature) appears as `working`, reason `no status recorded yet`.
- Two projects that share a display name stay separate (keyed by namespace).

---

### Task 1: Find every unit in the vault

**Files:**
- Modify: `src/store/units.ts`
- Test: `test/store/list-all-units.test.ts`

**Interfaces:**
- Produces: `listAllUnits(vault: string): Array<{ repo: string; id: string; dir: string }>`: walks `<vault>` for `units/<id>/state.json`, where `repo` is the path of directories above `units` joined with `/`, skipping `.git`, `ledger`, `index` and `inbox`; sorted by `repo` then `id`; empty when the vault does not exist.

- [ ] **Step 1: Write the failing test**: two projects with two units each come back sorted with correct `repo` strings; a `units/<id>` folder with no `state.json` is skipped; a missing vault returns `[]`.
- [ ] **Step 2: Run** `npx vitest run test/store/list-all-units.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** (the walk in `findDigestFiles`, `src/store/index.ts` line 125, is the pattern).
- [ ] **Step 4: Run** the test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(store): list every unit across projects`.

### Task 2: The model

**Files:**
- Create: `src/board/collect.ts`
- Test: `test/board/collect.test.ts`

**Interfaces:**
- Consumes: `listAllUnits` (task 1); `readState` (`src/store/state.ts`); `readClaim` (plan 3); `readStatus`, `readProject` (plan 7); `applyClock`, `thresholdsFrom`, `Thresholds`, `StatusKind` (plan 7); `suggestWorklog` (`src/time/worklog.ts`); `DEFAULTS` (`src/config/defaults.ts`).
- Produces in `src/board/collect.ts`:
  - `interface BoardUnit { id: string; project: string; stage: StageName; cycle: number; status: StatusKind; reason: string; since: string; status_minutes: number; stage_minutes: number; owner: { key: string; display: string } | null; pr_url: string | null; questions: string[]; history_tail: string[]; evidence_kinds: string[] }` (`status_minutes` is the time since `since`; `stage_minutes` is active minutes in the current stage from the timers; `questions` come from the latest blocked report of the current stage; `history_tail` is the last 12 lines of `history.md`; `evidence_kinds` is the distinct kinds recorded in the current cycle)
  - `interface BoardProject { namespace: string; name: string; group: string | null; units: BoardUnit[]; counts: Record<StatusKind, number>; worst: StatusKind | null; oldest_wait_minutes: number | null; people: string[] }` (`counts` has every kind, zero filled; `worst` follows `STATUS_SEVERITY`; `oldest_wait_minutes` is the largest `status_minutes` among `waiting`, `waiting_long` and `attention`; `people` are distinct owner displays; units sorted by stage order, then `since`)
  - `interface BoardModel { generated_at: string; pulled_at: string | null; offline: boolean; projects: BoardProject[]; problems: string[] }`
  - `export const STATUS_SEVERITY: readonly StatusKind[]` = `['attention','waiting_long','stale','waiting','working','shipped']`
  - `collectBoard(vault: string, now: Date, opts?: { thresholds?: Thresholds; pulledAt?: string | null; offline?: boolean }): BoardModel`

- [ ] **Step 1: Write the failing tests** against fixture vaults: one project, three units (working, waiting 30 hours, shipped) gives the right `status` each (orange for the 30-hour wait), counts, `worst === 'waiting_long'`, `oldest_wait_minutes` equal to 30 hours; a stale claim marks a working unit `stale`; two projects group correctly and `people` lists distinct owners; a unit with no claim has `owner: null`; a unit with no `status.json` appears as `working` with reason `no status recorded yet`; a corrupt `state.json` lands in `problems` and the rest still appear; an empty vault gives `projects: []`; `project.yaml` name and group flow through; `history_tail` holds at most 12 lines; output survives `JSON.parse(JSON.stringify(model))` unchanged.
- [ ] **Step 2: Run** `npx vitest run test/board/collect.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `collectBoard` with `readState` wrapped in try/catch per unit.
- [ ] **Step 4: Run** the test, then `npm test`. Expected: PASS.
- [ ] **Step 5: Build and verify**: `npm run typecheck && npm run build && npm run check:dist && npm test`. Commit `feat(board): collect a cross-project board model from the vault` with `dist/`.
