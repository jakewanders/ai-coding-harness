# Portfolio, Unit Panel and Entry Point Implementation Plan (plan 10 of 11)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **Frontend work:** before starting, invoke the `frontend-design:frontend-design` skill (the owner's standing instruction), once. The look is decided and approved.

**Goal:** Finish the board: the portfolio level across projects, the unit detail panel, and the way people open it (an MCP tool, a `/harness:board` skill and a terminal script).

**Architecture:** Two more pure renderers in `src/board/render/`, a `renderBoard` that assembles the whole document, and one `board` tool with `render` and `data` actions. The skill and the script both call the tool, so there is one implementation. Pulling happens in the tool, then `collectBoard` and `renderBoard` run on the fresh clone.

**Tech Stack:** TypeScript (Node 22), zod 4, vitest, Playwright MCP for the visual check.

**Spec:** `docs/superpowers/specs/2026-12-14-shared-board-design.md` ("The board": portfolio, unit, entry point). Look: `docs/superpowers/specs/2026-12-14-shared-board-journal-look.html`.

## Global Constraints

- TypeScript ESM on Node 22; relative imports end in `.js`; zod 4; tests under `test/` mirror `src/`.
- Output stays self-contained (no external assets) and every dynamic value goes through `escapeHtml`; a PR link is rendered as a link only when it starts with `http://` or `https://`, otherwise as plain text.
- The board is read-only: the tool writes only its output file, outside the vault, and never edits state.
- Done means `npm test`, `npm run typecheck`, `npm run build`, `npm run check:dist` pass with `dist/` committed, and `docs/tools.md` regenerated with `npm run gen:tools`.
- Default output path: `<HARNESS_HOME or OS home>/.harness/board/index.html` (use `defaultHome` from `src/store/paths.ts`).

## Review Focus

- A vault with no units renders the exact empty message: "No units yet. Start one with `unit start` and it will show up here."
- The state repo is unreachable: the board still renders from the local copy and the footer says so.
- A project's portfolio card takes the tape of its most urgent unit, and projects sort most urgent first.
- `board render` with `open: false` never starts a browser; an opener that fails does not fail the tool.
- A project name or group containing markup cannot break the page.

---

### Task 1: Unit panel

**Files:**
- Create: `src/board/render/unit.ts`
- Test: `test/board/render-unit.test.ts`

**Interfaces:**
- Consumes: `BoardUnit`; `unitAnchor`, `statusLabel`, `formatDuration`, `escapeHtml` (plan 9).
- Produces: `renderUnitPanel(unit: BoardUnit): string`: an `<aside class="panel" id="<unitAnchor>">` shown by the `:target` rule from plan 9's CSS, with the unit id and label, owner, time in stage and time in status, stage and cycle, the open questions as a list, the evidence kinds, the PR link (rule above), the history tail, and a close link to `#`.

- [ ] **Step 1: Write the failing tests**: every section appears for a full unit; a unit with no questions shows no questions heading; `javascript:alert(1)` as `pr_url` is plain text, `https://github.com/acme/site/pull/7` is a link with `rel="noopener"`; markup in history lines is escaped; the panel id equals `unitAnchor(project, id)`.
- [ ] **Step 2: Run** `npx vitest run test/board/render-unit.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(board): unit detail panel`.

### Task 2: Portfolio and whole-board assembly

**Files:**
- Create: `src/board/render/portfolio.ts`, `src/board/render/index.ts`
- Test: `test/board/render-portfolio.test.ts`

**Interfaces:**
- Consumes: `BoardModel`, `BoardProject`, `STATUS_SEVERITY` (plan 8); `renderProjectSection`, `renderPage` (plan 9); `renderUnitPanel` (task 1).
- Produces: `renderPortfolio(model: BoardModel): string`: a card per project sorted by `STATUS_SEVERITY` position of `worst` then name, with the tape of `worst` (none when the project has no units), count chips for the non-zero states in the mockup's wording (`7 working`, `4 waiting`, `1 waiting 1+ day`, `1 needs attention`, `1 shipped`, `1 stale`), a line `oldest wait <duration> · <n> people active` (or `nothing waiting · <n> people active`), each card linking to `#project-<slug>`; projects with a `group` are listed under a heading for that group, groups alphabetical, ungrouped last under `Other`. `renderBoard(model: BoardModel, opts?: { now?: Date }): string`: a full document with tabs `portfolio` and one per project, each project's section with `id="project-<slug>"`, every unit's panel, the empty message above for an empty model, a problems note when `model.problems` is non-empty, and the footer from `renderPage`. The portfolio tab is the default when there is more than one project; a single project opens on that project.

- [ ] **Step 1: Write the failing tests**: ordering and tape (a project with an `attention` unit sorts before one with only `waiting`, and carries `tape-attention`); chip wording for each state exactly as above; grouping and the `Other` heading; empty model message verbatim; one project opens on its project view and several on the portfolio; `problems` appear; the footer reflects `offline` and `pulled_at`; a project name `<b>x</b>` is escaped.
- [ ] **Step 2: Run** it. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it, then `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(board): portfolio level and whole-board document`.

### Task 3: The `board` tool

**Files:**
- Create: `src/tools/board.ts`, `src/board/open.ts`
- Modify: `src/registry/index.ts` (add `boardTool` to `allTools()`)
- Test: `test/tools/board.test.ts`, `test/board/open.test.ts`

**Interfaces:**
- Consumes: `pullVault`, `hasRemote` (plan 1); `collectBoard`, `BoardModel` (plan 8); `renderBoard` (task 2); `defaultHome` (`src/store/paths.ts`); `thresholdsFrom` (plan 7).
- Produces: `openInBrowser(path: string, spawn?: typeof import('node:child_process').spawn): void` (`open` on macOS, `xdg-open` on Linux, `cmd /c start` on Windows; detached; errors swallowed). Tool `board` with `access: 'read'` actions: `render { out?: string; project?: string; open?: boolean; pull?: boolean }` (defaults: `out` as above, `open` false, `pull` true): force-pulls when a remote exists and `pull` is true, collects, optionally filters to one project namespace, writes the HTML, opens it when asked, and replies with the path plus a one-line summary such as `3 projects, 14 units: 2 waiting, 1 needs attention`; `data { project?: string }`: replies with the `BoardModel` as JSON in the envelope data. Unknown `project` is a `fail` listing the known namespaces.

- [ ] **Step 1: Write the failing tests**: `render` writes the file at `out` and the reply includes the path and summary; `data` returns parseable JSON with the same projects; `project` filter keeps one project and an unknown one lists the known ones; with a remote and an unreachable origin the page footer says it could not reach the state repo; `open: false` never calls the opener (inject a fake `spawn`); an opener that throws does not fail the tool; `open.test.ts` checks the command chosen for each of `darwin`, `linux`, `win32` using a fake `spawn`.
- [ ] **Step 2: Run** both. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** both, then `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(board): board tool with render and data actions`.

### Task 4: Skill and terminal script

**Files:**
- Create: `skills/board/SKILL.md`, `src/flows/board.ts`, `src/scripts/board.ts`
- Modify: `src/flows/index.ts`, `.claude-plugin/plugin.json` (add `./skills/board`), `test/contracts/skills.test.ts` (allow a `NO_SOURCE_FLOWS = ['board']` exception to the `argument-hint` rule, with `argument-hint: "[project]"`)
- Test: `test/scripts/board.test.ts`

**Interfaces:**
- Consumes: the `board` tool (task 3); `makeContext` (`src/server.ts`); `dispatch` (`src/registry/tools.ts`).
- Produces: skill `board` (frontmatter `name: board`, `description`, `flow: board`, `argument-hint: "[project]"`; it references the shared `@root/skills/_shared` prose like the other skills, and its first action is `board render { "open": true }` followed by telling the user the path and the summary). Flow wiring follows how `setup` is registered (`src/flows/setup.ts`, `src/flows/index.ts`). Script `run(argv: string[], ctx: ToolContext, io: { write(s: string): void }): Promise<number>` supporting `--out <path>`, `--project <namespace>`, `--no-open`, `--no-pull`, `--json` (prints the model and exits), exit code 0 on success and 1 with a message on a bad flag. The compiled entry `dist/scripts/board.js` calls `run` with `makeContext()` when executed directly.

- [ ] **Step 1: Write the failing tests**: `run(['--no-open','--out',file], ctx, io)` writes the file and prints the path; `--json` prints JSON that parses to a `BoardModel`; `--project` filters; an unknown flag returns 1 and writes a usage line; the skills contract test passes with the new skill (run `npx vitest run test/contracts`).
- [ ] **Step 2: Run** `npx vitest run test/scripts test/contracts`. Expected: FAIL.
- [ ] **Step 3: Implement** the flow, skill, script and the contract exception.
- [ ] **Step 4: Run** them, then `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(board): /harness:board skill and terminal script`.

### Task 5: Visual check and build

- [ ] **Step 1: Generate a real board** from a fixture vault with three projects (use the fixture builder from plan 8's tests) through `node dist/scripts/board.js --no-open --out <scratchpad>/board.html` after `npm run build`.
- [ ] **Step 2: Open it with the Playwright MCP tools** at 1280 and 390 pixels wide. Expected: the portfolio matches the mockup (tapes, chips, ordering), clicking a project card shows its board, clicking a unit card opens its panel and the close link returns, the offline footer shows when the remote is removed. Fix differences and re-run.
- [ ] **Step 3: Build and verify**: `npm run gen:tools && npm run typecheck && npm run build && npm run check:dist && npm test`. Commit `feat(board): portfolio, unit panel and entry point` with `dist/` and `docs/tools.md`.
