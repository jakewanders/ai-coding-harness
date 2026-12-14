# Conflict-Free Shapes Implementation Plan (plan 6 of 11)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two people can act at the same moment without a merge conflict: non-owners add files instead of editing the owner's, and the ledger is one file per entry with ids that cannot collide.

**Architecture:** A non-owner's `unit answer` becomes an inbox file in the unit directory; the owner folds the inbox into `state.json` on its next owner-only call (a `beforeAction` step). The ledger moves from `<repo>/ledger.json` to `<repo>/ledger/<id>.json`, migrated on first touch, with random ids for new entries.

**Tech Stack:** TypeScript (Node 22), zod 4, vitest.

**Spec:** `docs/superpowers/specs/2026-12-14-shared-board-design.md` ("Conflict-free shapes").

## Global Constraints

- TypeScript ESM on Node 22; relative imports end in `.js`; zod 4; tests under `test/` mirror `src/`.
- Tests are hermetic (`test/setup.ts`); two actors are two `makeCtx` values with their own vault clone of one bare remote.
- No network calls other than git. The harness holds no tokens.
- Done means `npm test`, `npm run typecheck`, `npm run build`, `npm run check:dist` pass with `dist/` committed.
- New ledger ids are `L-` plus 6 lowercase base-36 characters. Existing `L-<n>` ids are kept exactly as they are.

## Review Focus

- A non-owner answers while the owner is mid-stage: no conflict on push or pull, and the owner's next call sees the answer in `state.answers`.
- `unit link` writes into sibling units' `state.json`: linking a unit someone else owns is refused with a message naming the owner, and nothing is written.
- A non-owner answers a unit that has no claim: the answer goes to the inbox and does not adopt the unit.
- A legacy `ledger.json` with `L-1`, `L-2` migrates with ids, text, status and notes intact, and the old file is removed; running the migration twice changes nothing.
- Two actors add ledger entries at the same moment: both survive after sync, with different ids.
- Two actors recheck the same entry at the same moment: the loser's result says the entry file changed, naming `ledger/L-…`, instead of failing silently.

---

### Task 1: Inbox

**Files:**
- Create: `src/store/inbox.ts`
- Test: `test/store/inbox.test.ts`

**Interfaces:**
- Consumes: `UnitState` (`src/store/state.ts`).
- Produces: `interface InboxEntry { id: string; kind: string; actor: string; at: string; payload: Record<string, string> }`; `writeInbox(dir: string, actorDisplay: string, kind: string, payload: Record<string, string>, now: Date): InboxEntry` (file `inbox/<compact ISO time>-<slug of actor>.json`, a numeric suffix if the name exists); `readInbox(dir: string): InboxEntry[]` (oldest first, skips corrupt files and the `done/` subfolder); `foldInbox(dir: string, state: UnitState): { state: UnitState; folded: InboxEntry[] }` (merges every `kind: 'answer'` payload into `state.answers`, moves folded files to `inbox/done/`, returns the new state without writing it).

- [ ] **Step 1: Write the failing tests**: write then read round trip with the right file name; two writes in the same millisecond by the same actor get distinct files; a corrupt file is skipped; `foldInbox` merges answers (later entries win on the same question), moves files to `done/`, and a second fold returns nothing; non-answer kinds are left in place.
- [ ] **Step 2: Run** `npx vitest run test/store/inbox.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(store): per-unit inbox for non-owner input`.

### Task 2: Route `unit answer` and fold on the owner's next call

**Files:**
- Modify: `src/tools/unit.ts` (`answer`, line 272), `src/registry/hooks.ts` (`beforeAction`)
- Test: `test/tools/unit-answer-inbox.test.ts`

**Interfaces:**
- Consumes: `readClaim`, `resolveActor` (plan 3); `writeInbox`, `foldInbox` (task 1); `writeState`, `appendHistory` (`src/store/state.ts`).
- Produces: `unit answer` writes the inbox file (and answers nothing else) when a claim exists and belongs to someone else, replying `Sent to <owner display>; they will see it on their next call`. When the caller owns the unit, or there is no claim, it behaves exactly as today and does not adopt. `beforeAction`, after the ownership check passes for an `owner_only` action, folds the inbox: `writeState` with the folded state and one history line per answer, `answer (from <actor>): <question> -> <answer>`.

- [ ] **Step 1: Write the failing tests** (two clones): the non-owner's answer lands in `inbox/` and `state.json` is unchanged; after sync the owner's next `unit route` sees the answer in `state.answers` and the history line names the answerer; an unclaimed unit is not adopted by a non-owner answer; the owner answering directly still writes `state.answers`; the `unit.answer` commit from the non-owner pushes without conflict while the owner has uncommitted evidence.
- [ ] **Step 2: Run** it. Expected: FAIL.
- [ ] **Step 3: Implement** both changes.
- [ ] **Step 4: Run** it, then `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(store): non-owner answers go through the inbox`.

Also in this task: `unit link` (`src/tools/unit.ts`, line 285) checks `readClaim` on every unit it would write and fails before writing anything when one is owned by another key; add a test for it to `test/tools/unit-answer-inbox.test.ts`.

### Task 3: Ledger as one file per entry

**Files:**
- Modify: `src/store/ledger.ts`, `src/tools/ledger.ts`, and every caller `npm run typecheck` flags (for example `src/gates/ledger.ts`)
- Test: update `test/store/` ledger tests and `test/tools/` ledger tests; create `test/store/ledger-files.test.ts`

**Interfaces:**
- Produces in `src/store/ledger.ts`: `ledgerDir(vault: string, repo: string): string` (`<vault>/<repo>/ledger`); `writeEntry(vault: string, repo: string, entry: LedgerEntry): void` (writes `ledger/<id>.json`); `newLedgerId(rand?: () => string): string`; `readLedger(vault, repo): Ledger` keeps its signature but reads every entry file, sorted by `created_at` then `id`, and first migrates a legacy `<repo>/ledger.json` (writes each entry as a file, removes the legacy file, leaves ids untouched). `writeLedger` and `nextLedgerId` are removed; the `ledger` tool's `add`, `recheck` and `close` use `newLedgerId` and `writeEntry`. Migration may run during a read action; the resulting files ride along with the next commit.

- [ ] **Step 1: Write the failing tests** (`ledger-files.test.ts`): migration keeps `L-1`/`L-2` with every field; running it twice is a no-op; `newLedgerId` matches `/^L-[a-z0-9]{6}$/`; two entries added "simultaneously" in two clones both survive sync with different ids; recheck by two actors on the same entry: the second push result names `ledger/L-…`; `list` on an empty repo returns no entries. Update the existing ledger tests that referenced the old file or sequential ids.
- [ ] **Step 2: Run** `npx vitest run test/store test/tools`. Expected: FAIL.
- [ ] **Step 3: Implement** the store changes and update the tool and every flagged caller.
- [ ] **Step 4: Run** the affected tests, then `npm test`. Expected: PASS.
- [ ] **Step 5: Build and verify**: `npm run gen:tools && npm run typecheck && npm run build && npm run check:dist && npm test`. Commit `feat(ledger): one file per entry with collision-free ids` with `dist/` and `docs/tools.md`.
