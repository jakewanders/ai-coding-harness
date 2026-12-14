# Rollout Implementation Plan (plan 11 of 11)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Someone with an existing local vault can move to a shared state repo in one command, the docs explain how a team works with it, and one end-to-end test proves three people can work through the whole lifecycle together.

**Architecture:** `adoptAll` walks the vault once: claims every unclaimed unit for the caller, writes status for each, splits the ledger, writes the shared `.gitignore`, and commits and pushes. It is exposed as `system adopt`. The end-to-end test drives three actors through the real tools against one bare remote and then renders the board from a third person's clone.

**Tech Stack:** TypeScript (Node 22), vitest, git CLI, Markdown.

**Spec:** `docs/superpowers/specs/2026-12-14-shared-board-design.md` (all sections; "Claims and ownership" for units with no claim).

## Global Constraints

- TypeScript ESM on Node 22; relative imports end in `.js`; tests under `test/` mirror `src/`.
- Tests are hermetic (`test/setup.ts`); actors are separate `makeCtx` values with their own vault clone, project checkout and git identity.
- No network calls other than git. The harness holds no tokens.
- Done means `npm test`, `npm run typecheck`, `npm run build`, `npm run check:dist` pass with `dist/` committed and `docs/tools.md` regenerated (`npm run gen:tools`).
- Version goes from 0.2.0 to 0.3.0 everywhere the plugin contract test requires agreement (`package.json`, `package-lock.json`, `.claude-plugin/plugin.json`, the marketplace file, `VERSION` in `src/index.ts`).

## Review Focus

- Running `system adopt` twice changes nothing the second time and creates no commit.
- Adopting with no remote configured migrates locally and pushes nothing, with a message saying so.
- A unit that already has a claim from someone else is left alone and listed as skipped.
- The recall `index/` directory is not committed (it is in the shared ignore rules) and is rebuilt after adoption.
- The README's example commands exist: every `harness` call it shows names a real tool and action.

---

### Task 1: `system adopt`

**Files:**
- Create: `src/sync/adopt.ts`
- Modify: `src/tools/system.ts` (new action, access `mutate`)
- Test: `test/sync/adopt.test.ts`

**Interfaces:**
- Consumes: `listAllUnits` (plan 8); `readClaim`, `writeClaim`, `claimUnit` (plan 3); `refreshStatus` (plan 7); `readLedger` (plan 6, which migrates a legacy ledger); `ensureSharedIgnore`, `commitAndPush`, `hasRemote` (plan 1); `resolveActor` (plan 3).
- Produces: `adoptAll(ctx: ToolContext): { adopted: string[]; skipped: Array<{ id: string; owner: string }>; ledgers: string[]; pushed: boolean; message: string }`. For every unit without a claim it writes a claim for the caller and refreshes status; units owned by another key are skipped; every namespace with a legacy `ledger.json` is migrated; `ensureSharedIgnore` runs with the configured `share_source`; then one `commitAndPush` with message `adopted <n> units by <display>` (no commit when nothing changed). Action `system adopt` returns the same data.

- [ ] **Step 1: Write the failing tests**: a hand-built legacy vault (two units without claims and with `worktree` inside `state.json`, plus a `ledger.json` with `L-1` and `L-2`) adopts both units for the caller, writes `status.json` for each, splits the ledger, writes the `.gitignore`, and a second clone sees all of it after one pull; a second run returns `adopted: []` and makes no commit; a unit claimed by another key is in `skipped`; no remote gives `pushed: false` and a message saying nothing was shared; the recall `index/` directory is not in the commit.
- [ ] **Step 2: Run** `npx vitest run test/sync/adopt.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `adoptAll` and the action.
- [ ] **Step 4: Run** the test, then `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(sync): adopt an existing vault into a shared state repo`.

### Task 2: End-to-end test with three actors

**Files:**
- Create: `test/e2e/shared-board.test.ts`

**Interfaces:**
- Consumes: the real tools through `dispatch`/`syncedDispatch` with `findTool`; `collectBoard` (plan 8); `renderBoard` (plan 10); helpers `makeRepo`, `runGit`, `makeTmpDir`, `makeCtx`.

Scenario, with a fake clock (`ctx.now`) advanced explicitly, one bare remote, three vault clones and three project checkouts with identities alice, bob and carol (`HARNESS_ACTOR` suffixes differ):

- [ ] **Step 1: Write the test as one `describe` with ordered steps**, asserting at each step:
  1. Alice and Bob both `unit start` `SIT-1`: Alice wins; Bob is refused with text naming Alice and has no local unit directory; Bob starts `SIT-2` fine.
  2. Alice reports `blocked` in `build` with one question. Carol pulls and collects the board: `SIT-1` is `waiting` with owner Alice and the question; `SIT-2` is `working` with owner Bob.
  3. Carol (a non-owner) answers through `unit answer`; her push has no conflict. Alice's next `unit route` shows the answer in `state.answers`; `SIT-1` is `working` again in Carol's collected board.
  4. The clock moves forward 5 hours with no Alice calls. Carol's board shows `SIT-1` as `stale`. Bob `unit takeover`s it: succeeds; the board shows owner Bob. Alice's next `evidence record` on `SIT-1` is refused naming Bob.
  5. `SIT-2` blocks on a question: at +1 hour `waiting`, at +25 hours `waiting_long`, at +49 hours `attention`.
  6. Alice and Carol add one ledger entry each at the same moment: after sync both exist with different ids and no conflict.
  7. `renderBoard` from Carol's clone contains `SIT-1`, `SIT-2`, `tape-attention` and the project name, and no unescaped angle brackets from unit ids.
- [ ] **Step 2: Run** `npx vitest run test/e2e/shared-board.test.ts`. Expected: PASS if plans 1 to 10 are correct; any failure is a bug in an earlier plan: fix it there, note it in the commit message, and re-run.
- [ ] **Step 3: Commit** `test(e2e): three actors share work through one state repo`.

### Task 3: Docs, version and housekeeping

**Files:**
- Modify: `README.md` (new section "Working as a team" with the flow: create a private state repo, run `/harness:setup`, `system store`, `system adopt`, how claims, stale and takeover work, `/harness:board`), `docs/README.md` (link the spec and plans), `CHANGELOG.md` (0.3.0 entry), `.gitignore` (add `.superpowers/`), the version files listed in Global Constraints, `docs/tools.md` (generated)

- [ ] **Step 1: Write the README section and the changelog entry.** Every command shown must exist; the section states that the state repo should be private and that `runs/`, `drafts/` and the machine-specific worktree path never leave a machine.
- [ ] **Step 2: Bump the version** in every file the contract test checks; run `npx vitest run test/contracts`. Expected: PASS.
- [ ] **Step 3: Check the README commands.** Run `npm run gen:tools`, then confirm each tool and action named in the new README section appears in `docs/tools.md`. Expected: all present.
- [ ] **Step 4: Build and verify** everything: `npm run typecheck && npm run build && npm run check:dist && npm test`. Commit `docs: shared state repo and board; release 0.3.0` with `dist/` and `docs/tools.md`.
- [ ] **Step 5: Whole-branch review.** Run `/code-review` over the combined diff of plans 1 to 11 before the release PR is opened.
