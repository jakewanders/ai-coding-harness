# Board Renderer, Project Level Implementation Plan (plan 9 of 11)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **Frontend work:** before starting, invoke the `frontend-design:frontend-design` skill (the owner's standing instruction), once. The look is already decided and approved; the skill is there to keep the build to quality, not to reopen the design.

**Goal:** Turn a `BoardProject` into the approved journal-look project board: tabs for by-stage and by-person, the tape legend, cards, and person and blocked filters, as a single self-contained HTML document section.

**Architecture:** Pure string-building functions in `src/board/render/`, one file per concern: formatting helpers, CSS, page shell, card, project views. No framework, no network assets, no build step. A small inline script handles the view switch and filters. Nothing here reads the vault or writes files.

**Tech Stack:** TypeScript (Node 22), plain HTML/CSS/JS strings, vitest, Playwright MCP for the visual check.

**Spec:** `docs/superpowers/specs/2026-12-14-shared-board-design.md` ("The board"). **The look is `docs/superpowers/specs/2026-12-14-shared-board-journal-look.html`: copy its tokens (colors, tape patterns, spacing, lettering) exactly.**

## Global Constraints

- TypeScript ESM on Node 22; relative imports end in `.js`; tests under `test/` mirror `src/`.
- The output is self-contained: no `@import`, no `<link>`, no `<script src>`, no `http://` or `https://` strings. The lettering font stack falls back offline: `'Patrick Hand', 'Segoe Print', 'Bradley Hand', 'Comic Sans MS', cursive`.
- Every escape goes through `escapeHtml`: unit ids, owner names, reasons, project names are untrusted text.
- State is never conveyed by color alone: each state has its own tape pattern and its own words on the card.
- Tape per state (from the approved mockup): working teal stripes; waiting yellow stripes; waiting_long orange stripes; attention red pinstripes (`#ee7a7a` / `#e06464`); shipped green gingham; stale no tape and a dashed scrap.
- Done means `npm test`, `npm run typecheck`, `npm run build`, `npm run check:dist` pass with `dist/` committed.

## Review Focus

- A unit id like `<script>alert(1)</script>` or an owner name containing `"` cannot break out of the markup.
- A project with no units renders an empty-state card, not a blank page; a stage with no units shows "nothing here".
- The `walkthrough` column appears only when a unit in that project is in it.
- 40 units in one stage stay readable (the column scrolls or wraps; cards do not overlap).
- A waiting unit with no claim says "waiting on its owner", not "waiting on null".

---

### Task 1: Formatting helpers

**Files:**
- Create: `src/board/render/format.ts`
- Test: `test/board/format.test.ts`

**Interfaces:**
- Consumes: `BoardUnit`, `StatusKind` (plans 7 and 8).
- Produces: `escapeHtml(s: string): string`; `formatDuration(minutes: number): string` (`0` gives `0m`, `59` gives `59m`, `60` gives `1h`, `80` gives `1h 20m`, `1440` gives `1d`, `1623` gives `1d 3h`; a zero trailing part is dropped); `formatAgo(fromIso: string, now: Date): string` (`just now`, `2 min ago`, `3 h ago`, `2 d ago`); `statusLabel(unit: BoardUnit): string` (working `agent working`; waiting and waiting_long `waiting on <owner name>` or `waiting on its owner` when unowned; attention `needs attention: <reason>`; shipped `shipped`; stale `quiet for <duration>`; the owner name is the part of the display before `/`); `tapeClass(kind: StatusKind): string` (`tape-working`, `tape-waiting`, `tape-waiting-long`, `tape-attention`, `tape-shipped`, `tape-stale`); `unitAnchor(project: string, id: string): string` (`panel-<slug of project>-<slug of id>`, slugs lowercase `[a-z0-9-]`).

- [ ] **Step 1: Write the failing tests** with exactly the values above, plus: an inventory test that every `StatusKind` has a distinct `tapeClass` and a non-empty `statusLabel`; `escapeHtml` handles `& < > " '`; `unitAnchor('github.com/acme/site', 'SIT-12')` is stable and contains no `/`.
- [ ] **Step 2: Run** `npx vitest run test/board/format.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(board): rendering helpers`.

### Task 2: CSS and page shell

**Files:**
- Create: `src/board/render/style.ts`, `src/board/render/page.ts`
- Test: `test/board/render-page.test.ts`

**Interfaces:**
- Produces: `export const BOARD_CSS: string` (the journal look: dot-grid paper, scraps, tapes with the patterns above, wavy-underlined stage names, highlighter owners, tabs, legend, panels via `:target`, responsive down to a phone width, visible keyboard focus, `prefers-reduced-motion` respected); `renderPage(opts: { title: string; body: string; now: Date; pulledAt: string | null; offline: boolean }): string` returning a full `<!doctype html>` document with the CSS and the board script inlined, and a footer line: `pulled <formatAgo>` when `pulledAt` is set, `could not reach the state repo; showing the local copy` when `offline`, nothing for a local-only vault.

- [ ] **Step 1: Write the failing tests**: the document starts with `<!doctype html>`, contains the title escaped, contains each of the six `tape-` classes in the CSS, and contains no `@import`, `<link`, `<script src` or `http`; the footer text for the three cases is exactly as above.
- [ ] **Step 2: Run** it. Expected: FAIL.
- [ ] **Step 3: Implement**, copying tokens from the approved mockup.
- [ ] **Step 4: Run** it. Expected: PASS.
- [ ] **Step 5: Commit** `feat(board): journal stylesheet and page shell`.

### Task 3: The card

**Files:**
- Create: `src/board/render/card.ts`
- Test: `test/board/render-card.test.ts`

**Interfaces:**
- Consumes: `BoardUnit`; helpers from task 1.
- Produces: `renderCard(unit: BoardUnit): string`, an `<article class="unit <tapeClass>">` carrying `data-status`, `data-owner` (the owner key or `unclaimed`) and `data-unit`; inside, an anchor to `#<unitAnchor>` wrapping the unit id, the `statusLabel`, the time (waiting, waiting_long, attention, stale and shipped show `formatDuration(status_minutes)`; working shows `formatDuration(stage_minutes)` plus ` · cycle <n>` when the cycle is above 0), and the owner chip (`unclaimed` when null).

- [ ] **Step 1: Write the failing tests**, one per state with the exact label and time text from the approved mockup (`SIT-9`, waiting on jake, `1d 3h`; `SIT-12`, agent working, `1h 20m`; `SIT-15`, needs attention: CI failed twice, `4d 6h`; `SIT-4`, shipped, `10m`; `SIT-18`, quiet for `6h`), plus the escaping cases from Review Focus.
- [ ] **Step 2: Run** it. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it. Expected: PASS.
- [ ] **Step 5: Commit** `feat(board): unit card`.

### Task 4: By-stage and by-person views, filters

**Files:**
- Create: `src/board/render/project.ts`
- Modify: `src/board/render/style.ts` (anything the views need), `src/board/render/page.ts` (the inline script)
- Test: `test/board/render-project.test.ts`

**Interfaces:**
- Consumes: `BoardProject`; `renderCard` (task 3).
- Produces: `renderLegend(): string` (the six tapes with their words: agent working, waiting on owner, waiting 1+ day, needs attention, shipped, stale claim); `renderProjectView(project: BoardProject, view: 'stage' | 'person'): string`; `renderProjectSection(project: BoardProject): string` (heading with `name` and the unit count, tabs `by stage` / `by person` that switch with the inline script and default to stage, the legend, both views, a person `<select>` and an "only blocked" checkbox). By stage: columns define, build, review, pr, wrap up, plus walkthrough only when occupied, each with a count and "nothing here" when empty. By person: a row per owner key sorted by display name, an `unclaimed` row last, the same stage columns. "Only blocked" keeps waiting, waiting_long and attention. The script toggles `hidden` using `data-status` and `data-owner`; with scripts off, both views are shown stacked.

- [ ] **Step 1: Write the failing tests**: by-stage default has five column headings and none for walkthrough; one unit in walkthrough adds the sixth; each card lands in the column for its stage; by-person has one row per distinct owner key, sorted, `unclaimed` last, each card in the right cell; the section contains both views, the legend, the select with one option per person plus "everyone", and the checkbox; an empty project renders the empty-state card with the words `No units in this project yet`; 40 units in one stage render 40 cards.
- [ ] **Step 2: Run** it. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it, then `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(board): by-stage and by-person project views with filters`.

### Task 5: Visual check and build

**Files:**
- Test: `test/board/render-sample.test.ts`; scratch output in the scratchpad directory, not the repo

- [ ] **Step 1: Write a sample test** that renders the mockup's data (units SIT-31, SIT-27, SIT-12, SIT-18, SIT-9, SIT-22, SIT-15, SIT-4 across the stages, owners priya, jake/session-2, sam/agent-a) through `renderPage` and asserts it contains all eight ids and all six tape classes. Run it: PASS.
- [ ] **Step 2: Render the sample to the scratchpad** and open it with the Playwright MCP tools at 1280 and 390 pixels wide. Compare with `docs/superpowers/specs/2026-12-14-shared-board-journal-look.html`. Expected: same tape patterns and colors, no overlapping text, tabs and filters work (click "by person", pick one person, tick "only blocked"), the keyboard focus ring is visible. Fix anything that differs and re-run.
- [ ] **Step 3: Build and verify**: `npm run typecheck && npm run build && npm run check:dist && npm test`. Commit `feat(board): project board renderer` with `dist/`.
