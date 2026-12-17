# Changelog

## Unreleased

### Changed: worktrees go in one folder beside the repository
- A unit's worktree is now `../<repo>.worktrees/<id>`, not `../<repo>-<id>`, so the folder
  that holds your repositories gains one entry per repository instead of one per unit. A
  unit that already has a worktree keeps it where it is.

### Added: `capabilities.worktree_dir`
- Sets the folder for a repository's worktrees, relative to its root: for example
  `.worktrees` to keep them inside the repository. An in-repo folder is added to
  `.git/info/exclude`, so `git status` stays clean. The repository root and folders inside
  `.git` are refused. See [Where worktrees go](README.md#where-worktrees-go).
- The folder is resolved from the main checkout, so a unit started from inside another
  unit's worktree doesn't nest its worktree there.

## 0.3.0 — 2026-12-15 (teams)

The team store, claims and the board, plus the renames below. Every section marked
Breaking needs action when you upgrade from 0.2.0: start from a fresh store and rename
the old config keys (or let them be upgraded in memory, as noted).

### Breaking: team store; new store layout, `store:` replaced by `team:`, no import of old vaults
- State now lives in a git-backed **team store** (`~/.harness/team` by default, `team.path`)
  as append-only JSON event files and write-once documents, replayed in git history order.
  The old vault layout (`state.json` per unit, sequential `L-<n>` ledger ids) is not read
  and not imported: start from a fresh store. Ledger ids are now `L-<6 random base32>`.
- The `store:` config section is removed and is an error pointing at the README's "Team
  setup". The user layer's `team:` section has `remote` (null: solo), `path`,
  `poll_seconds` (30) and `stale_after_minutes` (120).
- Full run logs, drafts and worktree paths stay on the machine (`~/.harness/local`); run
  summaries are capped at 300 characters. Every event and document passes the
  personal-data and credential scan before it is committed.
- One `repos:` key or ticket `repo` that cannot be a repo namespace now rejects that whole
  config layer. A key spelled differently from its namespace is read as the namespace, and
  `system doctor` notes it.
- Remote urls with a literal `%`, a query, credentials or an unusual scheme (anything but
  https, http, ssh, git and the plain `host:path` form) fall back to a local namespace, so
  those checkouts do not share units with teammates. In team mode a local namespace is
  per person: `local/<hash of your email>/<dir>`.

### Added: team collaboration
- The network rule changes: the engine talks to the network only to sync the team store
  with git (`git fetch`, `git pull`, `git push`, never a force-push); it never calls
  trackers, code hosts or chat.
- `harness` command line (`npm link` from a clone): `harness team init|join|status|sync`,
  `harness board` and `harness demo`. Exit codes: 0 ok, 1 failure (not joined included),
  2 usage error.
- Claims: `unit claim`, `release`, `depend` and `check`. A claim goes stale after 120
  minutes without its holder's activity. Start, claim, advance and depend check for
  conflicts and refuse with `needs_confirmation` and an `acknowledge` token; repeating the
  call with the token makes the `pre-unit` hook ask the user (never the holder; a token call
  it cannot check asks too). Edits and `git commit` in a unit someone else holds ask too,
  including a commit behind an env prefix, a wrapper such as `sudo` or `env`, a path to
  git, or `&`. SessionStart gives a team summary; the stop line names
  the holder and unsynced changes.
- Writes commit locally and push in the background; claims push in the foreground and are
  tentative while the remote cannot be reached. A claim queued behind a push already
  running on this machine is reported as saved and syncing shortly, not as offline.
- Foreground network calls, each git call capped at 10 s: `unit start` and `unit claim`
  fetch (always) and then push the claim, so a hanging remote can stall them about 20 s;
  `unit advance` fetches (at most once per 15 s) and pushes the claim when it takes it;
  `unit check`, the SessionStart hook and `harness team status` fetch at most once per
  15 s; any call on a tentative claim fetches first. The server's 30 s timer starts a
  detached `team sync` that fetches and pushes pending commits, using the plugin's own
  `dist/cli.js`.
- Sync refuses incoming history that changes or deletes files, adds symlinks or git
  attribute files, or rewrites history, and reports it until it is fixed upstream.
- `harness board`: a read-only local page (127.0.0.1, port 4477) with Projects, project
  board and People views. It fetches the team store but never pushes. `--json` prints one
  snapshot, whose `syncedAt` is the last successful pull. With no store it serves an empty
  board and says so. Ctrl+C, SIGTERM and a closing terminal (SIGHUP) stop it and the demo.
- `harness demo`: a two-machine walkthrough in a temp folder that ends by serving the
  board; `--no-open` serves it without opening the browser.
- `system doctor` replaces its store section with a Team section: remote (credentials
  hidden), identity, changes not synced yet, last fetch tried, write lock, any sync
  refusal, and "not joined" when `team.remote` is set without a clone; either one makes the
  report not healthy. Its proposed `repos:` key is the namespace the tools use, also in team
  mode without an origin.
- `team sync` on a machine with no team store fails (exit 1) and names the missing folder.

### Fixed: `pr_recorded` is now enforced
- The `pr_recorded` gate was registered on `wrap_up`, the terminal stage, which is never left,
  so nothing enforced it and a unit could close with no recorded pull request. Gates on the
  terminal stage are now entry gates: `unit advance` and `unit route` refuse to move a unit
  from `pr` to `wrap_up` until `pullreq record` has run.
- The gate accepts a `waiver` (`{ gate: "pr_recorded", rationale }`) for the case where the
  user chose not to open the PR. The `pr` skill says so.
- Fixed in the same pass: `.claude-plugin/plugin.json` listed `SKILL.md` files; the plugin
  spec wants skill directories (`claude plugin validate .` now passes).

### Breaking: pilot renamed to conductor
- The orchestration flow `pilot` is now `conductor`: `unit brief { "stage": "conductor" }`,
  `skills/conductor`, the flow name in the registry, and the source modules `src/conductor/`
  (`cluster`, `route`). Tool actions (`unit route`, `unit report`) are unchanged.

### Breaking: convoy renamed to batch
- The batch flow `convoy` is now `batch`: `unit brief { "stage": "batch" }`, `skills/batch`, the
  flow name in the registry, and the history line `batch siblings: ...`. `unit link` is
  unchanged. The persisted `siblings` field was never named after the flow, so no state
  migration is needed.

### Breaking: seats renamed to roles
- The capability seats (`tracker`, `codehost`, `docs`, `design`, `chat`, `reviewbot`) are now
  roles. The tool action `system seats` is now `system roles` (its YAML fragment starts with
  `roles:`), the brief header key `seats` is now `roles` (the contract string stays
  `harness-brief/1`), the brief section is `## Roles`, the config key is `roles`, and a gate
  requirement `seat:<name>` is now `role:<name>`. The README heading is `Roles`.
- A config file that still says `seats:` or `requires: seat:<name>` keeps working: the old
  spelling is upgraded in memory and shown as deprecated by `system doctor`. If both `seats` and
  `roles` are present, `roles` wins.

### Breaking: stage ids renamed
- Core stages are now `define`, `build`, `review`, `walkthrough`, `pr`, `wrap_up` (were `scope`,
  `build`, `review`, `verify`, `publish`, `close`). This changes the `stage` argument of `unit`
  actions, the stage skills (`skills/define`, `skills/walkthrough`, `skills/pr`,
  `skills/wrap_up`), the hook guard id `publish_gate` (now `pr_gate`) and the stage names in
  gate registrations. Gate ids are unchanged (`walkthrough_done`, `pr_recorded`, ...), as are the
  `digest wrapup` action and the `ledger close` action.
- Config: the mode flag `verify_after_publish` is now `walkthrough_after_pr`, and ticket
  `status_hints` keys and `custom_gates[].stage` use the new stage ids. The old spellings are
  still accepted and upgraded in memory; `system doctor` lists each one as deprecated. Files are
  never rewritten.
- Persisted state: there is nothing to migrate. The team store (above) does not read the old
  `state.json` files, so units from 0.2.0 do not carry over.

## 0.2.0 — 2026-09-04 (lean)

A middle ground between the full 0.1.0 pipeline and an unstructured session. The core
value stays: the per-repo vault with digests, recall and the carry-forward ledger;
evidence gates that the hooks enforce even on a raw `git commit`; requirements pinned to
numbered acceptance criteria with a scope ledger in the PR body. Batch runs (`convoy`),
ticket triage (`screen`) and browser validation (`verify`) are kept.

### Collapsed
- Ten core stages → six: scope, build, review, verify, publish, close. Plan and commit
  fold into build (the build brief carries the plan and commit procedure; `vcs commit`
  moves build → review). Revise and challenge fold into review (a review verdict other
  than ship routes back to build; the adversarial pass is a review column).
- Fourteen gates → ten: check_command_green, self_critique_recorded,
  defect_repro_before_fix, pii_audit_clean guard build; review_verdict_ship and
  ledger_reverified guard review; walkthrough_done, criteria_validated, claims_audited
  guard publish; pr_recorded guards close.
- Twelve evidence kinds → nine (impact, reach_audit and counterweight removed);
  thirteen review columns → six (criteria_forward, criteria_reverse, adversarial,
  diffaudit, ledger, browser).
- Three modes → two: thorough and sketch (sketch skips review and verify).
- The cycle increments each time review starts again.

### Removed
- Flows shape, botprs, draft. Tool `reviewbot` and the post-publish bot loop (the pilot
  brief runs `respond` once when a bot requests changes). The counterweight seat and the
  second-opinion provider chain. Actions `unit explain`, `unit reconcile`,
  `pullreq worklog`, `digest handoff`, `system tokens`, `system sync`.
- `docs/token-budget.md` and its drift test.
- `analyze impact` and `analyze reach` are informational: they print results and record
  nothing.

### Migration
- 0.1.0 vault states read without a schema bump: the old stage names plan, commit and
  revise normalize to build, challenge to review, on read. `seats.counterweight` still
  validates in config and is ignored.


## 0.1.0 — 2026-09-04

First release of `harness`, the tracker-driven development lifecycle engine, as a
coding-agent plugin with a stdio MCP server, stage skills, safety hooks and one example kit.

### Tools (13)

`unit` (start, status, list, brief, explain, advance, report, route, answer, reconcile,
link), `spec` (record, pin, criteria, related, get), `analyze` (impact, pii, claims, reach,
criteria_map), `evidence` (record, list, gates, check, synthesize), `diffaudit` (run,
rules), `exec` (commands, run, logs), `vcs` (fetch, diff, branch, worktree, status, commit,
cleanup), `pullreq` (body, record, threads, get, worklog), `ledger` (add, list, recheck,
close), `reviewbot` (ready, poll, threads, round), `digest` (write, get, history, handoff,
wrapup), `recall` (search, reindex), `system` (version, health, kits, doctor, config, infer,
sync, tokens, seats). Every response ends with the versioned JSON envelope; the inventory in
`docs/tools.md` is generated from the registry.

### Stages (10) and brief contract

scope, plan, build, commit, review, revise, challenge, verify, publish, close. Each stage
skill opens with `unit brief`, whose header follows the published `harness-brief/1`
contract (`docs/brief-contract.md`) and carries the unit, mode, stage, repo, worktree, seat
wiring, capabilities, live gate statuses, selected kit docs and any config-load problems.

### Flows (10)

pilot (conductor with state-driven routing, checkpoints, reconciliation and the review-bot
loop), convoy (batch with file-overlap clustering and an approval checkpoint), screen (four
structured validity calls with consensus), shape (story readiness plus a drafted
clarification), inspect (read-only PR review), respond (one batched commit per round with
drafted replies), aftercare (fix now / new ticket / reply only), botprs (dependency-bot
classification), draft (ticket drafting, filed only after approval), setup (first-run
conversation ending in a confirmed `.harness.yaml`).

### Gates (14) and evidence

check_command_green, self_critique_recorded, defect_repro_before_fix, pii_audit_clean,
impact_recorded, reach_audit_recorded, ledger_reverified, counterweight_consulted,
review_verdict_ship, challenge_passed, walkthrough_done, criteria_validated,
claims_audited, pr_recorded. One resolver serves `unit advance`, `unit route`,
`unit explain`, the hooks and the brief header; modes may only demote, and every demotion
is listed in the PR body. Twelve evidence kinds with concrete schemas and remedies; review
columns synthesize into ship / needs_attention / not_ready per cycle; the counterweight
resolves CLI → HTTP → declared same-model stub with a per-class finding cap.

### Run modes

thorough, express (merged review dispatch, two gate demotions, verify after publish) and
sketch (scope through commit only, banner in the PR body), plus custom modes via `extends`.

### Hooks

`hooks/guard.mjs` binds to the host's Bash and Stop events with no dependencies: bypass
flags, protected branches, staged credentials, oversized files, personal-data sinks
(warn), commit and publish gates, transition preview and the stop status line. On an
unbuilt checkout it blocks `git commit`, `git push` and PR creation with build instructions
and lets everything else pass with a warning.

### Kits and configuration

Four configuration layers (defaults, kit fragments, user file, repo file) with per-key
provenance, line-numbered validation errors and zero-config inference for node, PHP,
Python, Go, Rust and Makefile repos. Kits are discovered on `HARNESS_KIT_PATHS`,
`~/.harness/kits`, the plugin cache and a sibling kits checkout; `examples/kits/web-ui`
ships one capability-selected doc, two diff-audit rules and one gate override.

### Distribution

`.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `.mcp.json`, committed
`dist/` verified by `npm run check:dist`, a hermetic vitest suite, and a vocabulary lint
that keeps product names out of shipped files.
