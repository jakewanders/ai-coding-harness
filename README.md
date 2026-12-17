# harness

[![CI](https://github.com/jakewanders/ai-coding-harness/actions/workflows/ci.yml/badge.svg)](https://github.com/jakewanders/ai-coding-harness/actions/workflows/ci.yml) <!-- harness-lint: allow -->
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

`harness` makes an AI coding agent prove its work before it can commit or open a pull
request. It keeps the paperwork in code, so the agent cannot skip it by forgetting. It
enforces three things:

- **A commit needs evidence.** The tests ran green, the agent critiqued its own change, and
  it checked the added lines for personal data.
- **A pull request needs proof.** Every acceptance criterion is proven and every claim in
  the PR text is audited. Review must also end in a `ship` verdict first.
- **Dangerous shortcuts are blocked.** No `--no-verify`, no push to a protected branch, no
  staged credentials.

It works on its own with no setup. A small team can also share one git repository as a team
store: everyone sees who holds which piece of work, an agent asks before touching work
someone else holds, and `harness board` shows it all on a local page.

New to harness? Start with [Get started with harness](docs/getting-started.md).

Status: a Claude Code plugin, version 0.3.0, a personal project. It talks to the network
only to sync the team store with git; it never calls trackers, code hosts or chat, and it
holds no tokens. It reaches those services only through tools your session already has.

## Contents

- [Install](#install)
- [Get started](#get-started)
- [Team setup](#team-setup)
- [Board](#board)
- [How it works](#how-it-works)
- [Worked example](#worked-example)
- [Glossary](#glossary)
- [Reference](#reference)
- [Documentation](#documentation)
- [License](#license)

## Install

From a terminal:

```sh
claude plugin marketplace add jakewanders/ai-coding-harness
claude plugin install harness@ai-coding-harness
```

Inside a Claude Code session, `/plugin marketplace add jakewanders/ai-coding-harness` adds
the marketplace, and `/plugin` lets you pick `harness` and confirm the install.

The marketplace is named `ai-coding-harness` (`.claude-plugin/marketplace.json`) and the
plugin is named `harness` (`.claude-plugin/plugin.json`). The compiled `dist/` is committed,
so an install needs no build step.

To work on the plugin itself (Node 22 or newer):

```sh
npm ci
npm run build
npm test
```

`npm run typecheck` and `npm run check:dist` are the other two checks CI runs.

## Get started

[Get started with harness](docs/getting-started.md) walks you through a
first run in about 30 minutes: install the plugin, create a practice repository, and run one
unit through every stage.

In short:

1. Install the plugin (see [Install](#install)) and start a new Claude Code session.
1. Optional: in your repository, run `/harness:setup` once. It checks the install, maps your
   session's tools onto roles, asks about review bots, kits and environments, and writes
   `.harness.yaml` after you confirm. Without a config file, harness infers the test and
   check commands from your manifest and lockfile.
1. Start a unit with the `conductor` skill and say where the work comes from, for example
   `/harness:conductor ticket ABC-123` or `/harness:conductor text "Add a greeting"`. A unit
   can also come from a pull request, a URL or a file. The conductor sends each stage to a
   fresh subagent, asks the harness where to go next, and stops to ask you when a stage is
   blocked.

You don't call the harness tools by hand. Each stage skill requests its brief (the
harness's instructions for that stage, with the unit id filled in) and makes the calls.

## Team setup

Up to ten people, each running several agents, can share unit state through one git
repository, the **team store**. Everyone sees who holds which unit, and an agent is asked
to wait before it starts work someone else holds. With no team configured, the same store
lives only on your machine (solo mode) and nothing leaves it.

The `harness` command line comes from a clone of this repository (the plugin install stays
as it is):

```sh
git clone https://github.com/jakewanders/ai-coding-harness.git && cd ai-coding-harness   # harness-lint: allow
npm ci && npm run build && npm link        # puts `harness` on PATH
harness team init git@example.com:acme/harness-team.git   # first person: an empty repository
harness team join git@example.com:acme/harness-team.git   # everyone else
harness team status
harness demo                               # try it first: a local-only walkthrough
```

- **Identity.** Your email is `HARNESS_IDENTITY`, else `git config user.email`. Your name is
  `git config user.name`, else the part of the email before the `@`. There are no network
  lookups for names. `team init`, `team join` and every write refuse without an email and
  name the fix: `git config --global user.email you@example.com`.
- **`team init <remote>`** needs an empty remote. It creates the store at `team.path`
  (default `~/.harness/team`), or adopts the local-only store already there, and pushes it.
  A remote that already holds a team store is refused with the `team join` command to run.
- **`team join <remote>`** clones the remote's store into `team.path`, which must be empty
  or absent and outside any git repository. The cloned history is checked the way sync
  checks incoming changes (below) before anything lands.
- Both write `team.remote` and `team.path` to `~/.harness/config.yaml`. Running either
  again with the same remote only syncs. Remote urls are always printed without
  credentials.
- **`team status`** shows the store, the remote and what waits on you in the current repo.
  **`team sync [--quiet]`** fetches and pushes now; every write also starts it in the
  background. On a machine with no team store yet, `team sync` fails (exit 1) and names the
  missing folder.
- Exit codes: 0 ok, 1 failure (a configured `team.remote` this machine has not joined
  included), 2 usage error.
- **`system doctor`** (a tool action; the `setup` skill runs it) has a Team section: the
  store, its remote, your identity, changes not synced yet, the last fetch tried, whether
  the write lock is held, and why sync is stuck if it is. It says "not joined" when
  `team.remote` is set but this machine has no clone of it. A stuck sync or a team remote
  that is not joined makes the doctor report the setup as not healthy.

### How sharing works

- Every change to a unit or ledger entry is a new JSON **event** file, committed to your
  local clone under a machine-wide write lock. Nothing is edited in place, so teammates'
  commits never conflict. A unit's state is rebuilt by replaying its events in git history
  order, not by their timestamps, so a machine whose clock is off cannot win a race it lost.
- After each commit a background `harness team sync` pushes. A rejected push rebases and
  retries up to 3 times, with a 10 s timeout per push. Offline, writes still succeed and
  show "Not synced yet" until a later sync gets through.
- **Claims are the exception.** `unit start`, `unit claim`, and `unit advance` when it
  takes the claim, push in the foreground, because a claim is only real once others can see
  it. If the remote cannot be reached the claim is tentative and the tool says "Claimed
  offline". If another sync on this machine is already pushing, the tool waits up to 15 s
  for it, then says the claim is saved and syncs shortly.
- These calls reach the network in the foreground, and each git call gives up after 10 s:
  - `unit start` and `unit claim` fetch first (always), then push the claim. On a hanging
    remote such a call can stall for about 20 s: about 10 s for the fetch and about 10 s more
    for the push.
  - `unit advance` fetches at most once per 15 s per machine, and pushes the claim when it
    takes it from someone else.
  - `unit check` fetches at most once per 15 s per machine.
  - Any call on a unit whose claim is still tentative fetches first (always), to learn
    whether the claim lost.
  - The SessionStart hook and `harness team status` fetch at most once per 15 s per
    machine.

  Every other call works on the local clone; its writes push in the background.
- While a session runs, its server checks every `team.poll_seconds` (30 s). Unless a fetch
  ran in the last 15 s and nothing waits to push, it starts a detached `team sync`, which
  fetches and also pushes any pending commits. The server runs the plugin's own
  `dist/cli.js` for that, so sharing works without `harness` on PATH; `npm link` is only
  for typing `harness` commands yourself.
- Sync only accepts new plain files at the store's own paths. A fetched change that edits
  or deletes an existing file, adds a symlink or a `.gitignore`, `.gitattributes` or
  `.gitmodules`, adds a folder differing only in letter case from an existing one, or
  rewrites history is refused whole, and nothing is applied. `team status`, `system
  doctor`, the board and the session start summary report it (naming the commit and its
  author for a refused change) until it is fixed upstream. The engine never force-pushes.
- **What is shared:** events, the requirement, plan, review reports and digest of each
  unit, and the ledger. **What stays on your machine** (`~/.harness/local`): full run logs,
  drafts (`drafts/`, `pr-body.md`, `replies.md`, `aftercare.md`) and worktree paths. Run
  summaries are capped at 300 characters. Every event and document passes the personal-data
  and credential scan before it is committed, and a hit refuses the write.

### Claims and the pre-start check

A unit has at most one holder. Its status, in board order, is one of `ready`,
`in_progress`, `waiting_on_human` ("Waiting on owner"), `blocked`, `stale` or `done`. A
claim goes stale after `team.stale_after_minutes` (120) without an event from its holder.
Your own other session takes over silently once the holding session has been idle for more
than 15 minutes. A held unit gets an `activity` heartbeat at most every 15 minutes.

Before `unit start`, `claim`, `advance` or `depend`, the engine checks for trouble:
someone else holds the unit, the claim is stale, your other session is active on it, a
dependency is unfinished, files overlap with other work, or the unit waits on you. On any of
these the tool does nothing. It refuses with `needs_confirmation`, the warnings and an
`acknowledge` token. Repeating the call with the token makes the `pre-unit` hook ask you
first (a permission prompt) while one of those warnings still stands, so an agent cannot
approve its own token. That holds while the built guard is installed; see
[Hooks](#hooks) for an unbuilt checkout. The hook asks only on a call that carries a token.
On `start`, `claim` and `advance` it never asks the unit's holder, or you resuming your own
idle session. On `depend` it asks only the holder adding an unfinished dependency. A token
call the hook cannot check (no repo, no store, an unknown unit, an error) asks too: it
fails closed. `unit check` shows the same warnings without claiming. Holding several units
at once is mentioned, never blocked.

The hooks ask too before an edit or a `git commit` in a unit someone else (or your other
active session) holds right now. At session start the agent gets a short team summary for
the repo, and the stop line names the holder and any changes not synced yet.

## Board

```sh
harness board [--port N] [--no-open] [--interval S] [--json] [--project NS | --all]
```

`harness board` serves a read-only page of the team store from your own clone and opens it
in the default browser. It prints the url either way, and Ctrl+C (or closing the terminal)
stops it. With no team store on this machine it says so and serves an empty board.

- It binds to `127.0.0.1` only, on port 4477 or the first free one of the next 20.
  `--no-open` skips the browser.
- It never writes an event and never pushes. It fetches the team store every `--interval`
  seconds (default `team.poll_seconds`, 30), and **Refresh now** on the page fetches at
  once. The page asks the local server for a new snapshot every 10 s and when the tab
  regains focus. When a fetch fails the header says so and shows how old the data is. When
  a local write holds the store at that moment, the fetched commits wait for the next pull.
- Views are url hashes, so they can be bookmarked: **Projects** (`#/`, a count per status
  for each project), a **project board** (`#/project/<ns>`, one column per status) and
  **People** (`#/people`, `#/people/<ns>`, one row per person plus an "Unclaimed" row).
  Done shows the last 14 days, with a link to the older ones. Clicking a card opens its
  timeline. Run inside a repo, the board opens on that repo's project when the store has
  units for it; `--project` and `--all` pick the view instead.
- `--json` prints one snapshot from the local clone and exits, with no fetch. Its
  `syncedAt` is the last successful pull on this machine, or null. `--project` narrows it to
  one project.
- The page uses no external fonts or scripts. The server refuses any `Host` other than its
  own, accepts its one `POST` only from its own page, and sends a strict Content Security
  Policy.

### Demo

```sh
harness demo [--keep] [--no-open]
```

The demo builds a practice team in a temp folder: a bare remote and two machines, Ada's and
Ben's, each with its own home, config, git identity, store clone and project checkout. It
runs the real `harness team` commands and the real `unit` tool, and prints one sentence per
step. Ada claims `DEMO-1`, and Ben's claim of it is warned and declined. Ben makes `DEMO-2`
wait on `DEMO-1`, after being asked and confirming with the token. Ada asks a question that
waits on its owner, answers it and finishes `DEMO-1`. The demo then serves the board on
Ada's machine until Ctrl+C, and `--no-open` skips only the browser. Every stage gate is
turned off with a demo run mode, because there is no real code to check. Nothing outside the
temp folder is read for identity or written, and the folder is removed at the end (also on
a failed step) unless `--keep`. Ctrl+C during the story stops it, cleans up and exits 130.

## How it works

`harness` is a stdio MCP server (the tools), a set of stage skills (the instructions) and
safety hooks. The server keeps a record of each unit of work in the team store (a git
repository, shared or local-only, see [Team setup](#team-setup)), writes the text for the
brief, PR body and handoff notes, and refuses to move a unit forward until the evidence for
the current stage exists. The agent posts the text with its
own tools.

A coding agent given a ticket will usually produce a diff. What it does not reliably
produce is the discipline around it: acceptance criteria that stay pinned, a recorded test
run for the current code, review findings that are not forgotten, and a record a second
session can read. `harness` moves those parts out of the prompt and into deterministic code.

### Stages

Six stages, in order:

- **define**: decide what "done" means (pin the source, number the acceptance criteria).
- **build**: plan, implement, run the checks, critique the change, audit for personal data.
- **review**: independent review passes merged into one verdict.
- **walkthrough**: check it in a real browser. Only for repos that declare `browser_ui`.
- **pr**: prove each criterion, audit the claims, write the PR body.
- **wrap_up**: summarize, update the ledger and clean up.

```mermaid
flowchart LR
    define["define<br/>decide what done means"]
    build["build<br/>implement, check,<br/>self-critique, data audit"]
    review["review<br/>independent passes,<br/>one verdict"]
    walkthrough["walkthrough<br/>check in a real browser<br/>(browser_ui only)"]
    pr["pr<br/>prove criteria,<br/>audit claims, PR body"]
    wrap_up["wrap_up<br/>summarize and clean up"]

    define --> build
    build -- "vcs commit<br/>(commit gates)" --> review
    review -- "ship" --> walkthrough
    review -. "ship, no browser_ui" .-> pr
    walkthrough --> pr
    review -- "needs_attention or not_ready<br/>fix, then re-review (up to 4 rounds)" --> build
    pr -- "pr gates + PR recorded" --> wrap_up
    wrap_up --> done(["done"])
```

Two details the diagram compresses. A successful `vcs commit` is what moves a unit from
build to review. Evidence is scoped to a cycle, and the cycle counter goes up each time the
unit re-enters review after a fix, so a fix has to be re-checked and re-critiqued. After four
rounds of fixes without `ship`, `unit route` reports `blocked` and asks a human.

### Review verdicts

Review is a set of independent passes, called columns. Five are required (`criteria_forward`,
`criteria_reverse`, `adversarial`, `diffaudit`, `ledger`), and `browser` is added when the
repo declares `browser_ui`. Each finding has a severity: `blocker`, `major`, `minor` or
`note`. `evidence synthesize` merges the latest record of each column into one verdict
(`src/review/synthesize.ts`):

| Verdict | When | What happens |
|---|---|---|
| `ship` | All required columns are recorded, with no `blocker` and no `major`. `minor` and `note` findings do not change it. | The unit may leave review. |
| `needs_attention` | All required columns are recorded, there is no `blocker`, and at least one `major`. | Back to build: fix, then review again. |
| `not_ready` | Any `blocker` finding, or any required column is missing. | Back to build, the same route as `needs_attention`, but it means the review is incomplete or found something that must not merge. |

Both non-ship verdicts send the unit back to build, for up to four rounds of fixes;
only `ship` passes the `review_verdict_ship` gate.

Seven standalone flows sit outside this state machine. `conductor` drives a unit through
every stage. `batch` runs several units as a group. `screen` triages a ticket. `inspect` is
a read-only PR review. `respond` addresses review comments in one batched commit per round.
`aftercare` triages follow-up comments on a shipped unit. `setup` does first-run configuration.

## Worked example

The shipped `dist/` tools driven against a throwaway git repo, with `HARNESS_VAULT`,
`HARNESS_CONFIG` and `HARNESS_HOME` pointed at temp directories and no network. It was
captured on an earlier build, before the team features, so today's output can differ in
detail. Output is trimmed, and temp paths are shortened to `<tmp>`. The unit adds a greeting function; its criteria are `AC-1: Greets by
name` and `AC-2: Rejects an empty name`.

The agent has defined the unit, created the branch, edited `greet.js`, run the check and
the personal-data audit. It tries to commit with no self-critique recorded. The commit tool
and the hook on `git commit` both refuse, and name the exact call that fixes it:

```text
vcs { "action": "commit", "id": "SMK-1", "message": "feat: greeting" }

Commit refused: build-stage gates are failing.
- self_critique_recorded: record self_critique with { findings: [{ severity, text, addressed }] } (an empty findings list is valid)
```

The hook form of the same refusal (exit code 2, shown on stderr), and a bypass attempt:

```text
git commit -m "greeting"
BLOCKED by harness: commit_gate: build gates failing for SMK-1:
- self_critique_recorded [block] fail — record self_critique with { findings: [...] } ...

git commit --no-verify -m "x"
BLOCKED by harness: no_bypass_flags: verification bypass flags (--no-verify, --no-gpg-sign) are not allowed on git commit
```

The agent does what the remedy says, and the same commit is accepted:

```text
evidence { "action": "record", "id": "SMK-1", "kind": "self_critique", "payload": { "findings": [] } }
  -> Recorded self_critique for SMK-1 (cycle 0).
vcs { "action": "commit", "id": "SMK-1", "message": "feat: greeting" }
  -> Committed d4d7a07 on SMK-1-greeting: feat: greeting. Unit moved to review.
```

<details>
<summary>The rest of the run: review finds a problem, a fix, the PR gates</summary>

**Define** (before the commit above):

```text
unit start { "action": "start", "source": "ticket", "ref": "SMK-1", "text": "Add a greeting that says hello by name." }
  -> Started SMK-1 · define · cycle 0 · thorough · no branch.
spec criteria { "action": "criteria", "id": "SMK-1", "set": ["Greets by name", "Rejects an empty name"] }
  -> - AC-1: Greets by name
     - AC-2: Rejects an empty name
unit advance { "action": "advance", "id": "SMK-1" }
  -> SMK-1: define -> build.
```

**Review, cycle 0.** Five columns are recorded. The `adversarial` column records one major
finding (`"empty name is not rejected"`), so the verdict is `needs_attention` and the
unit cannot leave review:

```text
evidence { "action": "synthesize", "id": "SMK-1" }
  -> Cycle 0: needs_attention (blocker 0, major 1, minor 0, note 0).
unit { "action": "advance", "id": "SMK-1" }
  -> Cannot leave review: 1 blocking gate(s).
     - review_verdict_ship: review verdict for cycle 0 is needs_attention; fix the findings in build and re-review, then evidence synthesize
unit { "action": "advance", "id": "SMK-1", "to": "build" }
  -> SMK-1: review -> build.
```

**Build again.** The agent fixes `greet.js`, then re-runs the check, the audit and the
self-critique, because evidence is per cycle. The commit moves the unit into review as
cycle 1, and all five columns come back empty:

```text
vcs { "action": "commit", "id": "SMK-1", "message": "fix: reject empty name" }
  -> Committed f35d4d0 on SMK-1-greeting: fix: reject empty name. Unit moved to review.
     (envelope data: "stage": "review", "cycle": 1)
evidence { "action": "synthesize", "id": "SMK-1" }
  -> Cycle 1: ship (blocker 0, major 0, minor 0, note 0).
unit { "action": "advance", "id": "SMK-1" }
  -> SMK-1: review -> pr.
```

**pr gates.** The push hook and `unit advance` both refuse until two records exist:

```text
git push origin HEAD
BLOCKED by harness: pr_gate: pr gates failing for SMK-1:
- criteria_validated [block] fail — record criteria_validation with { results: [{ criterion: AC-n, status: proven|unproven|not_applicable, proof }] }
- claims_audited [block] fail — record claims with { claims: [{ text, status: verified|unverified|false, evidence }] }; analyze claims extracts them from the PR body
```

After recording `criteria_validation` (both criteria `proven`) and running `pullreq body`
and `analyze claims`, the gates pass. `walkthrough_done` reports `n/a` because the demo repo
has no `browser_ui`, so the walkthrough stage was skipped:

```text
Gates for pr (SMK-1, cycle 1):
- walkthrough_done [block] n/a
- criteria_validated [block] pass
- claims_audited [block] pass
```

`git push origin HEAD` is then allowed (exit 0), but `unit advance` is still refused by
`pr_recorded` until the PR is recorded with `pullreq record`. After that it moves the unit
to wrap_up. The recorded url was the placeholder `https://example.test/pr/1`; a real
session opens the PR with its own code-host tools.

</details>

## Glossary

| Term | Meaning |
|---|---|
| **unit** | One piece of work tracked end to end, keyed by an id (a ticket key such as `ABC-123`, a name you choose, or a generated `local-xxxxxxxx` for untracked text). Its events and documents (requirement, plan, reviews) live in the team store under `<repo namespace>/units/<id>`; its full run logs and drafts stay on your machine. |
| **stage** | One step of a unit's lifecycle: define, build, review, walkthrough, pr or wrap_up. A unit has exactly one current stage. |
| **cycle** | A counter, starting at 0, that goes up each time the unit re-enters review after a fix. Evidence is recorded per cycle. |
| **brief** | The instructions the engine renders for one stage (`unit brief`), which every stage skill requests first. It opens with a versioned YAML header (`harness-brief/1`, see [docs/brief-contract.md](docs/brief-contract.md)), then the role wiring, config problems, the requirement and the exact tool calls with the unit id filled in. |
| **role** | A job the engine needs done by a tool in your session, such as `tracker`, `codehost`, `docs`, `design`, `chat` or `reviewbot`. Each role lists the session tools that fill it. An unwired role means "skip the steps that need it and say so". |
| **gate** | A check over recorded evidence that must pass before a transition, commit or push. Gates have a severity (`block`, `warn`, `off`) and return a concrete remedy when they fail. |
| **evidence** | A typed record attached to a unit and cycle, validated against a schema. Nine kinds: `self_critique`, `defect_repro`, `screen_verdict`, `pii`, `criteria_validation`, `claims`, `waiver`, `browser_findings`, `review_column`. |
| **column** | One independent review pass, recorded as `review_column` evidence. Six names exist; the first five are required and `browser` is added when `browser_ui` is declared. See [Review verdicts](#review-verdicts). |
| **ledger** | A per-repo list of standing asks and past landings that outlive a single unit. Review rechecks open entries against each new diff so deferred work is not forgotten. |
| **kit** | A directory with a `kit.yaml` that adds opinions without code: a config fragment, convention docs selected by repo tags or capabilities, and diff-audit rules. See [Kits](#kits). |
| **batch** | A flow that runs several units together: define each, group them by predicted file overlap, get the grouping approved, then run the groups one after another. Units in a group are linked as siblings with `unit link`. |
| **conductor** | The flow that drives one unit through every stage, dispatching one fresh subagent per stage and asking `unit route` where to go next. It does no stage work itself. |
| **mode** | A named run preset: `thorough` (everything) or `sketch` (skips review and walkthrough; the PR body says nothing reviewed the diff). See [Modes](#modes). |
| **waiver** | A `waiver` evidence record with a written rationale that satisfies one named gate. The rationale travels into the PR. |

## Reference

- [Tools](#tools)
- [Gates](#gates)
- [Roles](#roles)
- [Modes](#modes)
- [Kits](#kits)
- [Hooks](#hooks)
- [Configuration](#configuration)
- [Why `dist/` is committed](#why-dist-is-committed)

### Tools

Twelve noun-grouped tools, each taking an `action`:

| Tool | Purpose |
|---|---|
| `unit` | start, status, list, brief, advance, report, route, answer, link, claim, release, depend, check |
| `spec` | requirement text, pinned source, numbered criteria, related items |
| `analyze` | impact radius, personal-data audit, claims, coverage reach, criteria map |
| `evidence` | record evidence, list it, resolve gates, synthesize a review verdict |
| `diffaudit` | run kit and config rules over added lines |
| `exec` | run profile or ad-hoc commands with logs kept on disk |
| `vcs` | fetch, diff, branch, worktree, status, gated commit, cleanup |
| `pullreq` | ghostwrite the PR body, record the PR, track review threads |
| `ledger` | add, list, recheck and close carry-forward entries |
| `digest` | write the unit summary, history, wrap-up |
| `recall` | keyword search over past units |
| `system` | version, health, kits, doctor, config, infer, roles |

Every response ends with a versioned JSON envelope (`v`, `ok`, `summary`, `data`, `next`).
The full action inventory is generated from the registry into
[docs/tools.md](docs/tools.md) by `npm run gen:tools`.

### Gates

Ten gates, by the point where they bite (ids are the real gate ids in `src/gates/`):

| Point | Gate | Blocks when |
|---|---|---|
| `vcs commit` in build | `check_command_green` | the latest check (or test) run in this cycle did not exit 0 |
| | `self_critique_recorded` | no `self_critique` evidence this cycle (an empty findings list is valid) |
| | `pii_audit_clean` | no `pii` audit this cycle, or it has findings and no waiver |
| | `defect_repro_before_fix` | the unit is a bug and has no `defect_repro` with red output (or waiver) |
| Leaving review | `review_verdict_ship` | the cycle's synthesized verdict is not `ship` |
| | `ledger_reverified` | warns only: open ledger entries not rechecked |
| Leaving pr, and push or PR creation | `criteria_validated` | any acceptance criterion is missing or `unproven` |
| | `claims_audited` | no `claims` evidence this cycle |
| | `walkthrough_done` | only with `browser_ui`: some criterion is not `pass` in `browser_findings` |
| Entering wrap_up | `pr_recorded` | no `pullreq record` on the unit and no waiver (for when the PR was deliberately not opened) |

Severity is `block`, `warn` or `off`. Config can soften a gate and run modes can demote it,
but a demotion is always listed in the PR body.

### Roles

The roles the engine consults are `tracker`, `codehost`, `docs`, `design`, `chat` and
`reviewbot`. Each lists the tool names that fill it, for example a tracker role holding
`mcp__tracker__get_issue`. An unwired role means "skip the steps that need it and say so".
Stage briefs show the roles that stage consults. The `system roles` action proposes the
wiring from your session's tool names, and the `setup` skill writes it to config after you
confirm.

### Modes

`thorough` runs everything. `sketch` runs one subagent from define through build, skips
review and walkthrough, and opens the PR body with a banner stating nothing reviewed the
diff. Custom modes extend these in config; every demotion is listed in the PR body under a
"Not proven" section.

### Kits

A kit is a directory with `kit.yaml` (a config fragment plus `docs` and `rules`) found on
`HARNESS_KIT_PATHS`, `~/.harness/kits`, the plugin cache, or a sibling kits checkout. Docs
are selected by repo tags and capabilities into the brief header; rules run as the
`diffaudit` review column. [examples/kits/web-ui](examples/kits/web-ui) is the shipped
example.

### Hooks

`hooks/guard.mjs` binds to the host's Bash, Edit/Write, `unit` tool, SessionStart and Stop
events. It does the following:

- **Blocks** verification bypass flags (`--no-verify`, `--no-gpg-sign`), plain force-pushes
  (`--force-with-lease` is allowed), pushes to protected branches (by default `main`,
  `master` and `release/*`), staged credentials and oversized files. It also blocks commits
  that fail the unit's build gates, and pushes or PR creation that fail the pr gates.
- **Warns** on personal data heading to a sink.
- **Lets a protected-branch push through on purpose** when `HARNESS_ALLOW_PROTECTED=1` is
  set or the command ends with `# harness: allow-protected`. The push then goes through
  with a warning. The agent can add that comment itself, so treat it as a convenience, not
  a control.
- **Runs the team checks:** it asks before conflicting work (see
  [Claims and the pre-start check](#claims-and-the-pre-start-check)), records heartbeats,
  gives the session a team summary at start, and prints the unit's status, holder and
  unsynced changes on stop.
- **Finds the unit** from the current branch name. With no matching unit, the unit checks
  (gates, holder asks) stay silent, and the general checks (bypass flags, protected
  branches, credentials, file size) still run.
- **Guards an unbuilt checkout**, meaning a clone where `dist/` is missing or
  doesn't load. It blocks `git commit`, `git push` and PR creation with build instructions
  and lets everything else pass with a warning that names the fix. Until you build, the
  team checks don't run either: edits and `unit` calls carrying a token pass without
  asking. Treat that warning as an install defect to fix.

### Configuration

Layers, rising precedence: built-in defaults, kit fragments, `~/.harness/config.yaml` (or
`HARNESS_CONFIG`), then `.harness.yaml` at the git root. Mappings merge; lists and scalars
replace. A broken layer is skipped and reported in every brief and in `system doctor`.
Repo namespaces are lower case, so `repos:` keys match whatever their letter case, and two
keys in one layer that differ only in case are an error for that layer.
The user layer's `team:` section configures the team store:

```yaml
team:
  remote: git@example.com:acme/harness-team.git   # null (the default): solo, nothing leaves the machine
  path: ~/.harness/team                           # where the store's clone lives
  poll_seconds: 30                                # how often the server and the board fetch
  stale_after_minutes: 120                        # when a claim goes stale
```

The old `store:` section is an error that points here; old vaults are not imported.

#### Where worktrees go

The build stage works in a git worktree for each unit. By default, every repository gets
one folder beside it that holds all of its worktrees, so your projects folder gains one
entry, however many units you run:

```text
~/repos/
├── my-app/                   ← your checkout
└── my-app.worktrees/
    ├── ABC-123/              ← the unit's worktree, on branch ABC-123-<title>
    └── local-1a2b3c4d/
```

To keep the worktrees inside the repository instead, set `worktree_dir` in that repo's
`capabilities`. The path is relative to the repository root:

```yaml
repos:
  example.com/acme/my-app:   # the repo namespace, from its origin url
    capabilities:
      worktree_dir: .worktrees   # worktrees at my-app/.worktrees/<id>
```

When the folder is inside the repository, harness adds it to `.git/info/exclude`, so
`git status` stays clean and nothing is added to your `.gitignore`. Before you choose this,
check the tools that don't read git's ignore files. Test runners, `tsc`, linters, file
watchers and Docker build contexts can find the nested copies of your code. For example,
`npm test` in the main checkout might also run each worktree's tests. A name that starts
with a dot, such as `.worktrees`, avoids many of these, because most file globs skip
hidden folders by default. Node also looks for packages in parent folders, so a worktree
without its own `node_modules` uses the main checkout's.

`worktree_dir` can also point outside the repository, for example `../worktrees`. It can't
be the repository root or a folder inside `.git`. A unit that already has a worktree keeps
it where it is. With `isolation: branch`, harness makes no worktree and ignores this
setting.

Environment variables override the defaults:

| Variable | What it sets |
|---|---|
| `HARNESS_CONFIG` | The user config file, in place of `~/.harness/config.yaml`. |
| `HARNESS_VAULT` | The team store folder, in place of `team.path`. (The name predates the team store.) |
| `HARNESS_LOCAL` | The folder for data that never leaves the machine (logs, drafts), in place of `~/.harness/local`. |
| `HARNESS_CACHE` | The cache folder, in place of `~/.harness/cache`. |
| `HARNESS_HOME` | The home directory that all of the above default under. The test suite points it at a temp folder. |
| `HARNESS_IDENTITY` | Your email, in place of `git config user.email`. |
| `HARNESS_SESSION_ID` | The agent identity for claims, in place of the session id from the SessionStart hook. |
| `HARNESS_KIT_PATHS` | Extra folders to search for kits. |
| `HARNESS_ALLOW_PROTECTED` | Set to `1` to let a push to a protected branch through with a warning. |

A repo's namespace comes from its `origin` url. A url carrying credentials, a query, a
literal `%` or an unusual scheme falls back to a local namespace, `local/<dir>`, and in team
mode to `local/<hash of your email>/<dir>` so teammates' unrelated checkouts never merge.
One `repos:` key or ticket `repo` that cannot be a namespace rejects that whole config
layer. A key spelled differently from its namespace (for example an old url form) is read
as the namespace, and `system doctor` notes it. The doctor's proposed `repos:` key is the
namespace the tools use. `system config` shows the merged result with provenance, proposes a
repo file, and writes it on request.

### Why `dist/` is committed

A plugin install is a clone, and the MCP server entry is `dist/server.js`. Committing the
compiled output means an install needs no build step and no dev dependencies, and the
safety hooks work immediately. The risk is that it goes stale relative to `src/`. Two
checks prevent that:

- `npm run check:dist` compiles `src/` into a temp directory and compares every file with
  `dist/`. It exits non-zero and lists each file that is missing, stale or extra.
- CI (the workflow in `.github/workflows/ci.yml`) <!-- harness-lint: allow -->
  runs on every push to `main` and every pull request, on Ubuntu and macOS: typecheck,
  tests, build, `npm run check:dist`, then `git diff --exit-code -- dist`, plus `npm audit`
  on runtime dependencies. A change to `src/` without a rebuilt `dist/` fails the build.

After editing `src/`, run `npm run build` and commit the result with the source change.

## Documentation

- [docs/getting-started.md](docs/getting-started.md): a first run, from install to a
  finished unit.
- [docs/README.md](docs/README.md) is the index.
- [docs/blueprint.md](docs/blueprint.md): the original design brief the harness was built
  from. It uses different names; a table at its top maps them.
- [The team collaboration design](docs/superpowers/specs/2026-12-14-team-collaboration-design.md)
  and [its implementation plan](docs/superpowers/plans/2026-12-14-team-collaboration.md).
- [docs/brief-contract.md](docs/brief-contract.md): the `harness-brief/1` header.
- [docs/tools.md](docs/tools.md): generated tool and action reference.
- [CHANGELOG.md](CHANGELOG.md)

## License

[MIT](LICENSE).
