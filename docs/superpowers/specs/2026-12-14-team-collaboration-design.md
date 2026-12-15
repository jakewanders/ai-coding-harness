# Design: team collaboration across machines

Status: approved by Jake on 2026-12-14 (section 10 calls accepted as written) · author: Jake Nelson (with Claude)

## 1. Intent

`harness` today is a single-person, single-machine tool. Each unit of work lives in a local
store (`~/.harness/vault`), and nothing outside that machine can see it. The next stage lets
a small team share one view of the work. That means up to ten developers, each running one
or more agents on one or more machines, with up to about 100 units in flight across all
statuses and all projects.

Why: Jake wants to run the harness across his own projects from several machines and agents
at once, and to bring other developers in on the same projects later. Today two agents can't
see each other's work, an agent can start something that collides with work already in
flight, and nobody can see the whole picture. A CTO or project manager should be able to
see every project at once.

Why git: a plain git repository is the shared store until the idea is proven. That avoids
building and running a server before the workflow is settled.

## 2. Goals

1. **Shared, durable unit state.** Every unit's status, owner, stage, blockers, questions,
   reports, review verdicts, digest and the per-repo ledger are shared through one team git
   repository. Any machine's agents can update them, wherever the machine is.
2. **Safe concurrency.** Any mix of agents and people is supported: one person with several
   agents on one machine, several people on one machine, several machines. No write is ever
   silently lost, and no two agents hold the same unit without someone having been warned
   and having agreed.
3. **A pre-start check.** Before an agent starts or picks up a unit, the engine checks for
   conflicts and blockers. If it finds any, it **warns and waits for the user to decide**.
4. **A board.** A local web app in the browser shows every unit as a board, either for one
   project or consolidated across all of them. It stays current by pulling the team repo
   every 30 seconds.
5. **Easy setup.** Anyone can clone the harness, build it, join (or create) a team store
   and try the whole thing, including a local demo that needs no hosted repo.

## 3. Non-goals

- No server, database or hosted service. Git is the only shared component.
- No notifications. "Waiting on a human" shows on the board, and nothing is sent anywhere.
- No hosted web app. The board runs locally on each viewer's machine (7.6); nothing is deployed.
- No syncing to trackers (Linear and others). The engine still never calls tracker, code
  host or chat APIs. The assistant keeps doing that with its own tools.
- No migration of existing vaults. Jake is the only user and will start fresh.
- No access control inside the team store. Anyone who can read the team repo sees every
  project in it.
- No scaling past roughly 10 developers and 100 active units. That's the point where this
  design is meant to be replaced.

## 4. Anti-goals (failures even if it "works")

- An agent's recorded work (a report, evidence, a claim, an answer) disappears because of a
  merge or a race.
- Two agents work the same unit and neither user was asked.
- The board shows old data as if it were current. Every card must show how old its
  information is.
- Ordinary tool calls get noticeably slower because they wait on the network.
- Personal data or secrets leak into the shared repo, which reaches more people than the
  local vault does.

## 5. Decisions already made

| # | Decision |
|---|---|
| D1 | The engine may `git pull` / `git push` the **team store only**. The existing rule still holds for everything else: the engine never calls tracker, code-host or chat services, and `docs/blueprint.md` §2 and the README are reworded to say so. |
| D2 | The team store is **a separate git repository**, one per team, covering every project. This lets a CTO or PM view combine all projects. |
| D3 | When the pre-start check finds a problem, it **warns and waits for the user to decide**. It neither refuses nor silently continues. |
| D4 | "Waiting on a human" always means **the unit's owner**. There are no notifications for now. |
| D5 | **Shared:** status, owner, claims, stage, cycle, blockers and dependencies, questions and answers, stage reports, review verdicts and columns, evidence records, one-line run summaries, commit and PR records, pinned source, requirement, plan, digest, ledger. **Local only:** full run logs, drafts of outbound posts, worktree paths, per-machine timers and idle gaps. |
| D6 | The board is a **local web app** (`harness board` opens it in the browser), built by each person from the repo. Simplicity first, with a cozy look. It pulls the team repo every **30 s** (configurable, with a Refresh now button). |
| D7 | A person is identified by **git `user.email`** and displayed by **git `user.name`**, with no network lookups. An agent is identified by its **Claude Code session id**. A claim belongs to the person, with the session recorded alongside it (7.4a). A claim with **no activity for 2 h** is stale, and anyone may take it over after a warning. |
| D10 | The board has a per-project, Jira-style board (one column per status) and a People view (status columns, one row per person) for workload. |
| D8 | Storage layout: **an append-only event log** (approach A below). |
| D9 | **No import** of existing vaults. The old layout is dropped. |

## 6. Approaches considered

**A. Event files (chosen).** Every change is a new small JSON file. A unit's current state
is rebuilt by replaying its events in order, and the result is cached locally. Two writers
never touch the same file, so git merges can't conflict. Claims are made atomic by pushing:
a rejected push means someone else got there first. This is the biggest rewrite, but it's
the only approach where concurrent writers can't lose data, and it gives a full per-unit
timeline for the overview.

**B. Snapshots per unit, split into shared and local parts.** This keeps `state.json` and
handles push conflicts with `pull --rebase`, a retry and a field-by-field merge. It's the
smallest change, but concurrent writers to one unit need hand-written merge rules, and a
bad merge loses reports silently. Rejected.

**C. A branch per unit, written only by its owner.** Rejected pushes give atomicity for
free. But about 100 branches makes the board's fetch heavier, and cross-unit data (ledger,
digests) still needs approach A or B. Rejected.

## 7. Design

### 7.1 Where things live

```
~/.harness/
  config.yaml                 user config (existing). Gains a `team:` section.
  team/                       clone of the team repo (path configurable)
  local/<repo-ns>/<unit-id>/  machine-local data: runs/ (full logs), drafts/, local.json
  cache/                      replayed state and the digest search index (rebuildable, never shared)
```

Team repository layout (the repo root is the old vault, reshaped):

```
harness-team.yaml                         { schema: 1, name: <team> }, written by `team init`
<host>/<owner>/<repo>/                    the existing repo namespace (src/store/paths.ts)
  units/<unit-id>/
    events/<event-id>.json                append-only, one file per event
    docs/<name>/<event-id>.md             write-once documents: source, requirement, plan,
                                          review column reports, digest. Latest by event order wins.
  ledger/<entry-id>/events/<event-id>.json
```

- **Event id:** `<UTC timestamp, filesystem-safe>-<actor short hash>-<4 random hex>`. It's
  unique without any coordination.
- **Ledger ids** stop being sequential `L-<n>`. The new form is `L-<6 random base32>`, which
  can't collide across machines.
- **Documents are never edited in place.** A new version is a new file, referenced from the
  event that wrote it, so documents get the same no-conflict guarantee as events.
- Nothing under `cache/` or `local/` is ever committed.

### 7.2 Events

Every event has this shape (zod-validated, schema-versioned):

```json
{
  "schema": 1,
  "id": "20261214T124401Z-3fa9c2-7b1e",
  "repo": "github.com/acme/web",
  "unit": "SIT-42",
  "type": "stage.advanced",
  "at": "2026-12-14T12:44:01.233Z",
  "actor": { "email": "jake@example.com", "name": "Jake Nelson", "agent": "<claude session id>", "machine": "<hostname hash>" },
  "data": { "from": "build", "to": "review", "cycle": 1 }
}
```

Starting set of types. Each maps onto a field of today's `UnitState`:

| Type | Replaces today's write to |
|---|---|
| `unit.created` | `createState` (id, source, mode, base branch, kind) |
| `claim.taken` / `claim.released` | new: owner and agent. `data.takeover_of` and `data.acknowledged[]` record warnings the user accepted. |
| `activity` | new: a heartbeat, emitted at most every 15 min while an agent works a unit (see 7.4) |
| `stage.advanced` | `applyTransition` (stage, cycle) |
| `report.recorded` | `reports[stage]` |
| `evidence.recorded` | `evidence[]` (payload included; PII-screened, see 7.8) |
| `run.recorded` | `runs[]`: command, exit code, a summary of 300 characters or fewer, timestamps. The log path stays local. |
| `commit.recorded`, `pr.recorded`, `pr.threads` | `commits[]`, `pr` |
| `review.verdict` | `reviews[cycle]` |
| `question.asked` / `question.answered` | `answers` plus the "waiting on human" status |
| `depends.set` | new: the list of unit ids this unit waits on |
| `doc.written` | pins a new document version (`docs/<name>/<event-id>.md`) |
| `bot.round`, `siblings.set`, `mode.set`, `kind.set` | the remaining optional fields |
| `history.note` | today's free-text `history.md` lines |

**Order.** The authoritative order of events is **their order in the team repo's history**.
History stays linear because every push rebases (7.3). Ties inside one commit break on the
event id. Events still waiting to be pushed sort after all pushed ones. The `at` timestamp
is only for display, so clock skew between machines can't reorder anything.

**Duplicate creation.** Two machines can each `unit start` the same id (for example SIT-42)
in a race or while offline. The first `unit.created` in history order wins. A later one is
replayed as a claim attempt (`claim.taken`), so it goes through the normal conflicting-claim
warning instead of forking the unit. **Namespaces:** in team mode, a repo with no remote
gets the namespace `local/<email hash>/<dir>` instead of `local/<dir>`, so two developers'
unrelated `local/foo` checkouts don't merge.

A namespace from a remote has only store-safe segments (`src/store/remote.ts`, R50, R54).
Only https, http, ssh and git URLs and the strict scp form `[user@]host:path` give one; a
remote helper (`ext::...`), a file path or any other scheme is treated like a repo with no
remote. A URL segment is percent-decoded once; if it still has characters outside
`A-Za-z0-9._-` or starts with a dot, it becomes `<slug>-<6 hex of sha256 of the lowercased
value>`. Every clone URL of one dev.azure.com or visualstudio.com repo, including the
`_full`, `_optimized` and legacy `_ssh` forms, gives `dev.azure.com/<org>/<project>/<repo>`.
A path under the ssh user's home (`alice@host:~/web`) names that user, as `~` and the first 8
hex of sha256 over the lowercased user name, so the name itself never reaches a committed
path (R72); without a user it is treated like a repo with no remote. A URL is
treated like a repo with no remote when its path holds a query (`?`, raw or percent-encoded),
a `#` that only decoding produces, or anything that can end a userinfo (a `:` with a later
`@`, an `@` inside a segment, or an `@` before a host name), checked on the raw path and on
every percent-decoding of it down to a fixed point. Each valid `%XX` decodes on its own, and
a path that still holds a `%` at the fixed point, or holds an escape that is not UTF-8 (such
as the overlong `%C0%BF`), is treated like a repo with no remote (R71, R72).
So no query and no credential marked by
URL syntax enters a namespace; a bare token used as a host or path segment looks like any
other name and can't be told apart. Before any write the store also refuses a namespace or
path that fails the credential screen (§7.8). Namespaces are lower case (R51). A typed namespace (a `repos:`
key, a ticket rule's `repo`, the `repo` input of `ledger` and `recall`) goes through the
same segment rules (R55), so `example.test/My Project/web` and
`dev.azure.com/org/project/_git/repo` name the repo their clones do; a typed value that
can't be a namespace is an error. Every namespace segment matches `^(?!\.)[A-Za-z0-9._-]+$`
or is an ssh home's `~` and 8 lowercase hex, so no namespace reaches into the store's `.git` (R57). Every event's `repo` is such a
namespace, and replay skips an event whose `repo` or `unit` differs from the stream path it
was read from (R69). A doc is read only from its own unit's
`<repo>/units/<unit>/docs/<name>/` with no symlink on the way, so no committed link reaches
the store's `.git` or another unit's docs.

**Replay.** `replay(events) → UnitState` builds the same `UnitState` shape that the gates,
stages, briefs and routing use today. Code that reads state barely changes. Code that
writes state changes: about 59 call sites outside `src/store/` currently call `writeState`,
`appendHistory`, `writeLedger` or `upsertEntry`. Those calls are replaced by typed
`record(event)` calls through one store API. No call site writes files directly any more.
Replayed state is cached in `cache/` and invalidated by the team clone's HEAD plus a count
of pending events.

**Documents on disk (the working directory).** Gates, briefs and skills read unit files
straight from disk today: `requirement.md`, `plan.md` and `reviews/cycle-N.json` in
`src/gates/pr.ts`, `src/gates/review.ts` and `src/stages/_shared.ts`. The build skill also
has the agent write `plan.md` with its own Write tool. All of that stays as it is.
- Each unit gets a **working directory**, `~/.harness/local/<repo-ns>/<unit-id>/`, the path
  `unitDir` now returns. The engine fills it with the latest version of every shared
  document, rebuilt from the team store whenever replay runs.
- **Capture.** On every `unit report`, `unit advance` and `vcs commit` for the unit, the
  engine checks the working directory's shared documents (the source, requirement, plan,
  review reports and digest) for changes since the last capture. It records each changed one
  as a `doc.written` event plus a write-once copy in the team store.
- Readers and the agent's own file writes keep working unchanged. Phase 1 stays limited to
  the store layer, and the skills don't change.

### 7.3 Sync

Every write goes through one module:

1. **Lock.** Take a machine-wide **write lock** on the team clone: a lock file holding the
   pid and a timestamp, treated as stale after 60 s. The lock is held only for local file
   writes and the local commit, which take milliseconds, and never across network calls.
   It serializes git across every agent and session on the machine, and it also fixes
   today's same-machine race in `writeState`.
2. **Write and commit.** Write the event file (and any document), then make a local commit
   with a message like `SIT-42 stage.advanced build→review (jake@…)`. The tool call returns
   at this point.
3. **Push in the background.** After committing, the writer starts a detached
   `harness team sync` process. A separate **push lock** makes sure only one runs per
   machine. If a sync is already running, the writer sets a "dirty" flag instead, and the
   running sync loops until the flag is clear. Each push has a 10 s timeout. A rejected push
   runs `git pull --rebase` (it can't conflict, because only new files are added) and
   retries up to 3 times. The push holds the write lock only for the rebase step itself.
4. **Offline.** If the push still fails, the commit stays local, and the unit shows
   `unsynced` until a later sync succeeds. The next write, the session hooks or a manual
   `harness team sync` start the retry. **Claims are the one exception:** `unit claim` (and
   `unit start`, which claims) pushes in the foreground and waits for the result, because a
   claim is only real once others can see it (7.4).

**Reads** use the local clone. A fetch runs before decisions that need fresh data (start,
claim, advance, the pre-start check), throttled to once per 15 s per machine through a
shared "last fetched" stamp file. While a session runs, the MCP server also fetches in the
background every 30 s, using the same throttle, so ten sessions on one machine still mean
one fetch per interval.

**No team configured** (solo mode): the clone is a local-only git repo. Writes commit and
skip the push, and sync reports itself as skipped rather than pretending. There's one code
path, with or without a team.

### 7.4 Claims, ownership and status

- **Claim.** `unit claim` records `claim.taken` and pushes **synchronously**. If the push
  fails (offline), the claim is **tentative**: the user is told, and the board shows it
  that way. After a successful push, the engine replays the events. If an earlier
  `claim.taken` from another agent with no release now comes first, this agent lost the race
  and goes into the warn-and-wait flow (7.5).
- **`unit start` claims the unit** it creates, so a unit is never "ready" while its creator
  is working on it.
- **Writes need the claim.** Anything that records work on a unit needs the actor to hold
  the claim: report, evidence, runs, `vcs commit`, advance, documents and PR records. A
  write from a non-holder gets the warn-and-wait flow (7.5), never a silent refusal. Reads
  (status, brief, route) need nothing. `unit answer` is reserved for the owner (D4).
- **Who counts as "you"** when the same person has another session is set out in 7.4a.
- **Owner** is the `email` of the current claim holder. **Waiting on a human** means waiting
  on that person (D4).
- **Release.** A claim is released explicitly by `unit release`, automatically when wrap_up
  completes, or implicitly when someone takes over a stale claim.
- **Activity.** Every event counts as activity. While an agent keeps working a unit without
  recording events (a long build), the hooks emit an `activity` event when the last one is
  more than 15 minutes old. A claim is **stale** after 2 h with no events from its holder.
- **Derived status**, shown as board columns:

| Status | Rule (first match wins) |
|---|---|
| `done` | reached wrap_up and reported done |
| `waiting_on_human` | has unanswered `question.asked`, or the latest route decision is `blocked` with questions |
| `blocked` | depends on a unit that isn't `done`, or the stage failed beyond its retry cap |
| `in_progress` | has an active (non-stale) claim |
| `stale` | has a claim, but it has gone stale |
| `ready` | created, not claimed |

Each unit also shows `stage`, `cycle`, the latest review verdict, the PR link, and
`unsynced` when it has unpushed events.

### 7.4a Who a claim belongs to (decided by Jake)

A session id changes whenever a session restarts or is cleared, so tying a claim to the
session alone would make Jake's own resumed work look "claimed by another agent."
Rule: **a claim belongs to the person (email), and the session is recorded with it.** When
the same person acts from a different session:
- the holding session has no events for more than 15 min: the claim moves to the new
  session silently (a resume);
- the holding session was active within 15 min: warn and wait, because two of your own
  agents are probably working the same unit at once.

### 7.5 The pre-start check (warn and wait)

The check is one pure function, `checkStart(unit, actor, teamState) → Warning[]`. It runs
before `unit start` and `unit claim`, and before `unit advance` when the actor doesn't hold
the claim. Warnings:

1. **Claimed by another agent**, active or tentative. The warning names the person, the
   agent and how long ago it was last active.
2. **Stale claim by someone else.** Taking it over is allowed after confirmation.
3. **Depends on unfinished units.** The warning names each one and its status.
4. **File overlap with in-flight units.** This uses the predicted `Files:` from the
   requirement, the same signal batch clustering uses (`src/conductor/cluster.ts`), plus the
   files changed in the other units' recorded commits.
5. **You already hold other active claims**, so this agent would be juggling more than one
   unit.
6. **Your units are waiting on you:** a count of open questions addressed to this owner.

**How it waits, in two layers:**

- **Engine layer** (deterministic). If there are any warnings, the tool returns
  `ok: false, summary: "needs_confirmation"` with the warnings and an `acknowledge` token.
  The skill text tells the agent to show the warnings and ask the user. Once the user
  decides to go ahead, the agent repeats the call with `acknowledge: <token>`. The accepted
  warnings are recorded in `claim.taken.data.acknowledged`, and the board shows them.
- **Hook layer** (so it can't be skipped). A `PreToolUse` hook runs the check against the
  local clone, without touching the network. When something is wrong, it returns Claude
  Code's **`ask`** permission decision with the warnings as the reason, and Claude Code
  pauses to ask the user directly. Its triggers are deliberately narrow so it doesn't
  prompt on every edit:
  - On the harness `unit` tool (start, claim, advance): the full check, unless the call
    carries a valid `acknowledge` token.
  - On Edit, Write and `git commit` inside a unit's worktree: **only** when the unit is now
    held by someone other than you (7.4a), or when your claim was taken over. Warnings that
    stay true after you accept them (#3 to #6: dependencies, overlap, other claims, waiting
    questions) are asked once, at claim time. They're recorded in `claim.taken.acknowledged`
    and don't trigger again.
- A **`SessionStart` hook** prints a short team summary for the current repo: your active
  claims, questions waiting on you, stale claims, and unsynced events.

### 7.6 The board (a local web app)

`harness board` is a new CLI entry point. `package.json` gains `"bin": { "harness": "dist/cli.js" }`.
The command starts a small local web server and opens the board in the default browser.
Simplicity comes first: the server uses only `node:http`, and the page is plain HTML, CSS and
JavaScript with no framework, no build step, no new dependencies and no external fonts or
scripts.

**How it runs**
- The server binds to `127.0.0.1` only, on port 4477 by default (`--port`), or on the next
  free port. It opens the page with `open` or `xdg-open`, which `--no-open` skips. It's
  read-only, needs no login, and never writes to the team repo. A PM only needs read access
  to the team repo, and the board uses its own clone.
- The server pulls the team repo every **30 s** (`--interval`). The page asks the server for
  a fresh snapshot (`GET /api/snapshot`) every 10 s and when the tab regains focus. Both
  requests are local and cheap.
- **Refresh now** on the page calls `POST /api/refresh`, which fetches straight away.
- The static files live in `board/` (`index.html`, `board.css`, `board.js`). They're added
  to `package.json` `files` and served from the plugin root.
- `harness board --json` prints one snapshot and exits, for scripts and tests. The page and
  `--json` read the same snapshot builder.
- Views are URL hashes (`#/`, `#/project/<ns>`, `#/people`, `#/people/<ns>`), so a view can
  be bookmarked or sent to someone.

**Three views.** Each uses the derived statuses (7.4) as columns, in the same order:
Ready, In progress, Waiting on owner, Blocked, Stale, Done. Done shows only the last 14
days, with a link to the rest.

1. **Projects** is the home page and the CTO or PM overview. It has one row per project
   with a count per status, and clicking a row opens its board.
2. **Project board** is one project with a Jira-style column per status and a card per
   unit. It's the default when `harness board` runs inside a repo.
3. **People** shows workload, with status columns and one row per person. A final
   "Unclaimed" row holds Ready units. It covers one project, or all projects when opened
   from the Projects page.

```
┌ harness ─ acme ─────────────────── [Projects] [Board] [People] ──── Updated 12 seconds ago  (Refresh now) ┐
│ acme/web                                                                                                  │
│  Ready 1        In progress 2          Waiting on owner 1     Blocked 1          Stale 0     Done 3       │
│ ┌──────────┐   ┌──────────────────┐   ┌──────────────────┐   ┌───────────────┐              ┌─────────┐ │
│ │ SIT-51   │   │ SIT-42           │   │ SIT-44           │   │ SIT-47        │              │ SIT-39  │ │
│ │ Add CSV  │   │ Greeting API     │   │ Login rate limit │   │ Billing page  │              │ ...     │ │
│ │ ○○○○○○   │   │ ●●●○○○ review    │   │ ●○○○○○ define    │   │ ●●○○○○ build  │              │ ●●●●●●  │ │
│ │          │   │ Jake Nelson, 3m  │   │ Maria Lopez, 41m │   │ Waits on      │              │         │ │
│ │          │   │                  │   │ 2 questions      │   │ SIT-42        │              │         │ │
│ └──────────┘   └──────────────────┘   └──────────────────┘   └───────────────┘              └─────────┘ │
└───────────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

**Cards** look like index cards pinned to a board. Each shows:
- the unit id and the requirement title;
- a **stage strip** of six dots, one per stage from define to wrap_up, with the current
  stage named;
- the owner's name and how long ago they were last active;
- the one signal that matters most: open questions, the latest review verdict, "Waits on
  SIT-42", "Not synced yet" or "Started despite a warning" (with the accepted warnings on
  hover).

Clicking a card opens a side panel with the unit's timeline: every event, newest first, in
plain words ("Jake Nelson moved it from build to review").

**Look.** The brief is cozy and simple, aimed at a small team glancing at it many times a
day.
- Palette: a soft sage "felt" background (`#DDE5DE`), paper-white cards (`#FFFDF7`), ink
  text (`#26302C`), and one muted color per status for the card's top edge and the column
  count:
  - Ready: slate `#7B8A97`
  - In progress: deep teal `#2F7466`
  - Waiting on owner: mustard `#C59B21`
  - Blocked: plum `#8C4E7E`
  - Stale: stone `#A29D92`
  - Done: moss `#6B8C4C`
- Type: the system rounded face for headings and ids (`ui-rounded`, which is SF Pro Rounded
  on macOS, falling back to `system-ui`), and `system-ui` for everything else. Numbers use
  tabular figures. Text is sentence case, never all caps.
- One memorable element: the stage strip on every card. Everything else stays quiet: no
  gradients, no shadows beyond a 1px card edge, and no motion except the side panel sliding
  in and a brief highlight on cards that changed since the last refresh.
- A dark theme follows `prefers-color-scheme` (a deep forest background with the same
  status colors). There's visible keyboard focus, the board works with the keyboard alone,
  and below 700 px the columns stack.
- **Freshness is always visible.** The header shows "Updated N seconds ago". If a pull
  fails, it turns into a plain message: "Couldn't reach the team repo. Showing data from
  14:02. Retrying every 30 seconds."
- **Empty states give direction.** A project with no units says "No work here yet. Start a
  unit from Claude Code with /harness:conductor."

**Names.** People are shown by their **git `user.name`**. Each event records it as
`actor.name` next to `actor.email`, and the board uses the latest name seen for each email.
If there's no name, it falls back to the part of the email before the `@`. There are no
GitHub or other network calls for names.

### 7.7 Setup and trying it out

```
git clone <harness repo> && cd ai-coding-harness
npm ci && npm run build && npm link          # puts `harness` on PATH
harness team init git@github.com:acme/harness-team.git   # first person: lays out an empty repo
harness team join git@github.com:acme/harness-team.git   # everyone else
harness doctor                                # adds a "Team" section: remote, identity, sync, lock
harness demo                                  # local-only walkthrough, explained below
```

- `team init` and `team join` write `team.remote` to `~/.harness/config.yaml` and clone into
  `team.path`. They fail clearly when `git config user.email` is unset.
- `harness demo` creates a temporary bare repo as the "remote" plus two simulated machines.
  It runs a scripted flow: claim, a conflicting claim that warns, a question that's waiting,
  an answer, done. It then opens the board on it. This is how someone tries the system with
  no hosted repo, and the same fixture backs the integration tests.
- The Claude Code plugin install stays as it is (marketplace). The README gains a "Team
  setup" section.

Config (user layer):

```yaml
team:
  remote: git@github.com:acme/harness-team.git   # null = solo mode
  path: ~/.harness/team
  poll_seconds: 30
  stale_after_minutes: 120
```

The existing `store: { path, remote }` section is removed. That's allowed because there are
no other users (D9). The obsolete key gets a pointer error, following the existing config
policy.

### 7.8 Safety

- Every event payload and document goes through the existing personal-data scan
  (`src/analysis/pii.ts`) and the credential patterns used by the Bash guard before it's
  committed to the team store. On a hit, the write is refused with the findings, the same
  way the commit gate refuses. The shared repo reaches more people than a local vault.
- Run summaries are capped at 300 characters, and full logs never leave the machine (D5).
- The team store gets the same protected-branch and no-force-push rules: the engine never
  force-pushes it.

## 8. Phasing

Each phase can ship on its own and passes `npm test`, `typecheck` and `check:dist`.

1. **Event store, local only.** Event schema, ids, the layout, the lock, `record` and
   `replay`, the cache. Every one of the ~59 call sites moves to `record`. Ledger and digest
   index move onto events. Solo mode behaves as today.
2. **Identity, claims, status, pre-start check.** `unit claim`, `release`, `depend` and
   `check`; derived status; `needs_confirmation` with acknowledgement tokens; skill text
   updates.
3. **Git sync.** Team clone, commit, push, rebase and retry, offline pending, fetch throttle,
   background fetch, ordering by commit history. Integration tests against local bare repos
   with several simulated machines.
4. **Hooks.** The `PreToolUse` `ask` hook, the `SessionStart` summary, `activity`
   heartbeats, and the Stop status line gaining owner and sync state.
5. **CLI and board.** `dist/cli.js`, the snapshot builder, the local server and API,
   `board/` static page with three views, `--json`, and `harness team status` / `sync`.
6. **Setup and docs.** `team init` / `join`, the doctor's Team section, `harness demo`,
   README, blueprint §2 and §4 rewording, CHANGELOG.

## 9. Left to the builder

- The exact event type list beyond the table in 7.2, and the zod schemas.
- The lock implementation (a lock file or `mkdir`) and its stale timeout, as long as it's
  safe across processes on macOS and Linux.
- How the MCP server learns the Claude Code session id. Hooks receive `session_id` in their
  payload. If the server can't see it directly, a `SessionStart` hook can record it where
  the server finds it, keyed by the parent process. Whatever the mechanism, the hook and
  the server must agree on the same agent id, because the claim checks compare them.
- The exact plugin MCP tool name to match in the `PreToolUse` hook (verify it against a
  live install).
- Fine details of the board's layout, spacing and keyboard shortcuts, within the look in 7.6.
- How `harness demo` scripts its two simulated machines.

## 10. Calls made by Claude, not yet confirmed by Jake

- ~~The board's columns are statuses and its swim lanes are projects.~~ Replaced by Jake's
  decision: a per-project Jira-style board plus a People view with a row per person (7.6), shown
  as a local web app in the browser (Jake, 2026-12-14). My call on top of that: a Projects home page with counts per status, as the drill-down
  entry point and the CTO overview.
- `stale` is its own column in every view, so abandoned claims are visible.
- Dependencies between units are set explicitly with `unit depend`. The agent fills them in
  from tracker blocking links at define time, and the engine doesn't guess them. File
  overlap is a warning only (7.5 #4).
- Heartbeats run every 15 min, the push timeout is 10 s, and the background fetch shares the
  board's 30 s interval with a 15 s throttle.
- The old `store:` config section is removed outright rather than deprecated.
- The PII and credential scan applies to everything written to the team store.
- Ordinary writes push in the background, and only claims wait on the network (7.3).
- `unit start` claims, and writes from a non-holder go through warn-and-wait (7.4).
- The first `unit.created` wins, and a duplicate becomes a claim attempt. Repos with no
  remote get a per-person `local/` namespace in team mode (7.2).
- The working directory is rebuilt from the store, and documents are captured on
  report, advance and commit (7.2).
- The edit-time hook asks only about a different holder or a lost claim (7.5).
- Several people sharing one OS account set `HARNESS_IDENTITY=<email>` per shell, which
  overrides git `user.email`. Separate OS accounts need nothing.
