# Team Collaboration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let up to ten developers, each running several agents, share unit state through one git repo. That covers claims, a warn-and-wait pre-start check enforced by hooks, and a local web board.

**Architecture:**
- Every change to a unit or ledger entry becomes an append-only JSON event file in a git-backed team store.
- `UnitState` is rebuilt by replaying events in git-history order, so existing gates, routing and briefs keep reading the same shape.
- A machine-wide lock serializes local commits, and a detached sync process pushes in the background. Claims are the exception: they push in the foreground.
- Hooks and the engine share one pure `checkStart` function.
- `harness board` serves a static page from a `node:http` server bound to localhost.

**Tech Stack:** TypeScript (tsc 7), Node ≥ 22, zod 4, vitest 5, git CLI, the MCP SDK (existing), `node:http`, and plain HTML/CSS/JS for the board.

**Spec:** `docs/superpowers/specs/2026-12-14-team-collaboration-design.md`. Read it alongside this plan. Section references like (§7.3) point into it.

## Global Constraints

- No new runtime dependencies. `dependencies` stays `@modelcontextprotocol/sdk`, `yaml`, `zod`.
- The engine talks to the network only through `git fetch` / `git pull` / `git push` on the team store, never by force-pushing (§5 D1, §7.8).
- Identity: email = `HARNESS_IDENTITY`, else `git config user.email`. Display name = `git config user.name`, else the email's local part. Agent = the Claude Code session id. There are no network lookups for names (§5 D7).
- A claim is stale after **120 min** without an event from its holder (`team.stale_after_minutes`). The same person's other session takes over silently once the holding session has been idle **> 15 min** (§7.4a).
- Heartbeat `activity` event: at most every **15 min**. Push timeout: **10 s**, with **3** rebase retries. Write lock is stale after **60 s**. Fetch throttle: **15 s** per machine. Board and server poll: **30 s** (`team.poll_seconds`). The page polls the local server every **10 s**.
- Run summaries are capped at **300** characters. Full logs, drafts (`drafts/`, `pr-body.md`, `replies.md`, `aftercare.md`) and worktree paths never enter the team store (§5 D5).
- Everything written to the team store passes the PII and credential scan first (§7.8).
- Statuses, in board order: `ready`, `in_progress`, `waiting_on_human` (labelled "Waiting on owner"), `blocked`, `stale`, `done` (§7.4, §7.6).
- Board: binds `127.0.0.1`, default port **4477**, is read-only, has no external fonts or scripts, and uses the palette hex values from §7.6 verbatim.
- Copy is sentence case, never all caps, with active verbs (§7.6).
- Tests stay hermetic. Remotes are local bare repos under `makeTmpDir`, never the network. `HARNESS_VAULT` keeps pointing tests at the store root.
- Every task ends with `npm run typecheck && npm test` green. `npm run build && npm run check:dist` must pass before each commit, because `dist/` is committed.
- There is no migration of the old vault layout (§5 D9). The old `store:` config key gets a pointer error.

## Review Focus

1. **A machine's clock is minutes off.** Events must still order by git history, not by `at`, so a late-clocked claim never wins a race it lost. Test: Task 14 `orders by commit order despite clock skew`.
2. **A laptop goes offline mid-unit.** Ordinary writes succeed and show `unsynced`, a claim reports `tentative`, and everything pushes on the next successful sync. Tests: Task 15 `writes succeed offline and are marked unsynced`, `claim offline is tentative`.
3. **Two agents on one machine write the same unit at the same moment.** Both events land and neither is lost. Test: Task 3 `serializes concurrent writers across processes`.
4. **A new teammate has no `user.email` set.** Every write and `team join` fails with a message naming the fix (`git config --global user.email you@example.com`), never with a stack trace. Tests: Task 1 `missing email names the fix`, Task 18 `join refuses without an email`.
5. **A malformed or newer-schema event file shows up**, for example from a hand edit or a newer teammate build. Replay skips it, reports it in `skipped`, and the board still renders. Test: Task 5 `skips malformed and future-schema events`.

---

## File map

| File | Responsibility |
|---|---|
| `src/team/identity.ts` | `resolveActor`: email, name, agent, machine |
| `src/team/session.ts` | session id handoff from the SessionStart hook to the MCP server |
| `src/store/events.ts` | event zod schema, types, ids, file names |
| `src/store/lock.ts` | cross-process lock files |
| `src/store/log.ts` | store init, append and commit events, read events in history order |
| `src/store/replay.ts` | `replayUnit`, `replayLedger` |
| `src/store/local.ts` | local root, `local.json` (worktree), workdir paths |
| `src/store/workdir.ts` | materialize shared docs, capture changed docs |
| `src/store/unit-store.ts` | the facade every tool uses: `loadUnit`, `record`, `listUnits` |
| `src/store/screen.ts` | PII and credential screen for outgoing events and docs |
| `src/team/claims.ts` | claim holder, staleness, derived status |
| `src/team/check.ts` | `checkStart`, warnings, acknowledgement tokens |
| `src/team/sync.ts` | fetch throttle, push with retry, background sync spawn, pending count |
| `src/team/summary.ts` | SessionStart summary text |
| `src/board/snapshot.ts` | the JSON the board and `--json` read |
| `src/board/server.ts` | local http server, polling, refresh |
| `board/index.html`, `board/board.css`, `board/board.js` | the page |
| `src/cli.ts` | `harness board | team init|join|sync|status | demo` |
| `src/demo/run.ts` | scripted two-machine demo |
| Modified | `src/store/{units,state,vault,paths,ledger,index,history}.ts`, every file in `src/tools/`, `src/flows/{aftercare,respond}.ts`, `src/hooks/*`, `hooks/hooks.json`, `hooks/guard.mjs`, `src/config/{schema,defaults,legacy}.ts`, `src/system/doctor.ts`, `src/server.ts`, `package.json`, skills, README, `docs/blueprint.md`, `docs/tools.md`, CHANGELOG |

---

## Phase 1: event store (local only)

### Task 1: Identity

**Files:**
- Create: `src/team/identity.ts`
- Test: `test/team/identity.test.ts`

**Interfaces:**
- Produces: `interface Actor { email: string; name: string; agent: string; machine: string }`. Also `resolveActor(cwd: string, env: NodeJS.ProcessEnv): Actor` and `class IdentityError extends Error`.
- `agent` comes from `readSessionId(env)` (Task 16). Until then it is `env.HARNESS_SESSION_ID ?? \`pid-${process.ppid}\``. Put that fallback in a local `agentId(env)` helper that Task 16 replaces.
- `machine` is the first 8 hex characters of the sha256 of `os.hostname()`.

- [x] **Step 1: Write the failing tests**

```ts
it('uses git user.email and user.name', () => {
  const repo = makeRepo({ 'a.txt': 'x' }); runGit(['config', 'user.email', 'jo@example.test'], repo); runGit(['config', 'user.name', 'Jo Park'], repo);
  expect(resolveActor(repo, {})).toMatchObject({ email: 'jo@example.test', name: 'Jo Park' });
});
it('HARNESS_IDENTITY overrides the email', () => { /* same repo */ expect(resolveActor(repo, { HARNESS_IDENTITY: 'sam@example.test' }).email).toBe('sam@example.test'); });
it('falls back to the email local part for the name', () => { /* unset user.name */ expect(resolveActor(repo, {}).name).toBe('jo'); });
it('missing email names the fix', () => {
  expect(() => resolveActor(dirWithNoEmail, { GIT_CONFIG_GLOBAL: '/dev/null' })).toThrow(/git config --global user.email you@example.com/);
});
```

- [x] **Step 2:** Run `npx vitest run test/team/identity.test.ts`. Expected: FAIL (module not found).
- [x] **Step 3: Implement `resolveActor` in `src/team/identity.ts`.** Use `git(['config', 'user.email'], cwd)` from `src/git/exec.ts`. Pass `env` through so `GIT_CONFIG_GLOBAL` works in tests.
- [x] **Step 4:** Run it again. Expected: PASS.
- [x] **Step 5:** Commit: `feat(team): resolve actor identity from git`.

### Task 2: Event schema and ids

**Files:**
- Create: `src/store/events.ts`
- Test: `test/store/events.test.ts`

**Interfaces:**
- Produces:

```ts
export const EVENT_SCHEMA = 1;
export const EVENT_TYPES = ['unit.created','claim.taken','claim.released','activity','stage.advanced','report.recorded',
  'evidence.recorded','review.verdict','run.recorded','commit.recorded','pr.recorded','pr.threads','answers.recorded',
  'depends.set','doc.written','field.set','history.note','ledger.added','ledger.updated'] as const;
export type EventType = typeof EVENT_TYPES[number];
export interface HarnessEvent { schema: 1; id: string; repo: string; unit: string | null; ledger?: string; type: EventType; at: string; actor: Actor; data: unknown }
export type EventDraft = Pick<HarnessEvent, 'type' | 'data'> & { ledger?: string };
export const EventSchema: z.ZodType<HarnessEvent>;            // per-type data schemas via z.discriminatedUnion on `type`
export function newEventId(at: Date, actor: Actor, rand?: () => string): string; // `${YYYYMMDDTHHMMSSmmmZ}-${sha256(email).slice(0,6)}-${4 hex}`
export function newLedgerId(rand?: () => string): string;      // `L-` + 6 chars of Crockford base32
```

- `data` shapes:
  - `unit.created {source, mode, base_branch, tracked, kind}`
  - `claim.taken {acknowledged: string[], takeover_of: string | null}`
  - `claim.released {reason: 'manual' | 'done' | 'takeover'}`
  - `stage.advanced {to}`
  - `report.recorded {report: Report}`
  - `evidence.recorded {record: EvidenceRecord}`
  - `review.verdict {cycle, verdict}`
  - `run.recorded {run: RunRecord}`
  - `commit.recorded {commit}`
  - `pr.recorded {pr}`
  - `pr.threads {threads}`
  - `answers.recorded {answers}`
  - `depends.set {on: string[]}`
  - `doc.written {name, file}`
  - `field.set {field: 'kind' | 'branch' | 'source' | 'siblings' | 'bot' | 'mode', value}`
  - `history.note {text}`
  - `ledger.added {entry: LedgerEntry}`
  - `ledger.updated {patch}`
- Reuse the existing zod schemas in `src/store/schema.ts`.

- [x] **Step 1: Write failing tests:** `newEventId sorts lexically by time`, `ids from one ms differ`, `ledger ids match /^L-[0-9A-HJKMNP-TV-Z]{6}$/`, `rejects unknown type`, `rejects wrong data for type`, `accepts every type with a valid sample` (one table-driven case per type).
- [x] **Step 2:** Run. Expected: FAIL.
- [x] **Step 3:** Implement.
- [x] **Step 4:** Run. Expected: PASS.
- [x] **Step 5:** Commit: `feat(store): event schema and ids`.

### Task 3: Cross-process lock

**Files:**
- Create: `src/store/lock.ts`
- Test: `test/store/lock.test.ts`

**Interfaces:**
- Produces: `withLock<T>(file: string, fn: () => T, opts?: { staleMs?: number; waitMs?: number }): T`. It's synchronous: it creates the lock file with `fs.openSync(file, 'wx')` holding `{pid, at}` and spin-waits with `Atomics.wait` 25 ms steps, up to `waitMs` (default 10 000). A lock older than `staleMs` (default 60 000) or with a dead pid (`process.kill(pid, 0)` throws) is broken.
- Also `class LockTimeoutError extends Error`.

- [x] **Step 1: Write failing tests:** `runs fn and removes the lock`, `breaks a stale lock`, `breaks a lock whose pid is dead`, and `serializes concurrent writers across processes`. The last one spawns 4 `node -e` children that each append its pid 50 times to one file under `withLock` (import from `dist/store/lock.js` after build, or use `tsx`-free `node --experimental-strip-types` against `src`). Expect exactly 200 lines and no interleaved partial lines.
- [x] **Step 2:** Run. Expected: FAIL.
- [x] **Step 3:** Implement.
- [x] **Step 4:** Run. Expected: PASS.
- [x] **Step 5:** Commit: `feat(store): cross-process lock`.

### Task 4: Event log I/O

**Files:**
- Create: `src/store/log.ts`
- Modify: `src/store/vault.ts` (delete `ensureVault`/`ensureUnitDir`; move needed bits here)
- Test: `test/store/log.test.ts`

**Interfaces:**
- Consumes: Task 2 and Task 3.
- Produces:

```ts
export function ensureStore(root: string): void;              // mkdir, git init (main), commit harness-team.yaml {schema:1, name:null} if absent
export function eventsDir(root: string, ns: string, unit: string): string;   // <root>/<ns>/units/<unit>/events
export function ledgerEventsDir(root: string, ns: string, entry: string): string; // <root>/<ns>/ledger/<entry>/events
export function appendEvents(root: string, events: HarnessEvent[], docs?: Array<{ rel: string; content: string }>, message?: string): void;
  // under withLock(<root>/.git/harness-write.lock): write files, `git add` them, `git commit -q -m <message> --no-verify` with
  // author = first event's actor (name/email via -c user.name/-c user.email). One commit per call.
export function readEvents(root: string, dir: string): { events: HarnessEvent[]; skipped: Array<{ file: string; reason: string }> };
  // order = commit order: `git log --reverse --format=%x00%H --name-only --diff-filter=A -- <dir>`; within a commit, by id.
export function storeHead(root: string): string | null;
```

- [x] **Step 1: Write failing tests:**
  - `ensureStore is idempotent and commits harness-team.yaml once`
  - `appendEvents makes one commit per call with the actor as author`
  - `readEvents returns events in commit order even when ids sort the other way` (hand-craft two events whose ids invert their commit order)
  - `readEvents reports malformed json in skipped`
- [x] **Step 2:** Run. Expected: FAIL.
- [x] **Step 3:** Implement. Use `execFileSync('git', …)` with `GIT_CONFIG_NOSYSTEM=1`.
- [x] **Step 4:** Run. Expected: PASS.
- [x] **Step 5:** Commit: `feat(store): append-only event log in git`.

### Task 5: Replay

**Files:**
- Create: `src/store/replay.ts`
- Modify: `src/store/state.ts` (add optional fields), `src/store/schema.ts`
- Test: `test/store/replay.test.ts`

**Interfaces:**
- Consumes: `applyTransition` (`src/store/transition.ts`) and Task 2.
- `UnitState` gains optional fields:
  - `claim?: { email: string; name: string; agent: string; at: string; acknowledged: string[]; takeover_of: string | null } | null`
  - `depends?: string[]`
  - `last_activity?: { email: string; agent: string; at: string }[]`, the latest event per agent
  - `history?: string[]`
  - `docs?: Record<string, string>`, mapping a doc name to its store-relative file
  - `created_by?: { email: string; name: string }`
- Produces: `replayUnit(events: HarnessEvent[]): { state: UnitState | null; skipped: Array<{ id: string; reason: string }> }` and `replayLedger(events: HarnessEvent[]): LedgerEntry | null`.
- Rules:
  - The first `unit.created` creates the state. A later `unit.created` is treated as `claim.taken {acknowledged: [], takeover_of: null}` from its actor (§7.2).
  - `stage.advanced` goes through `applyTransition(state, to, event.at)`, which also rebuilds the timers.
  - `pr.recorded` closes the open timer.
  - `claim.taken` sets `claim`. `claim.released` sets `claim` to null.
  - `report.recorded` appends to `reports[stage]`. If the report has a verdict and `stage === 'review'`, it also sets `reviews[cycle]`.
  - An event with `schema > 1` or an unknown type goes into `skipped` and replay continues.
  - `worktree` is always `null` here. Task 6 overlays it.

- [x] **Step 1: Write failing tests:**
  - `created then advanced twice yields stage review and cycle per applyTransition`
  - `second unit.created becomes a claim by its actor`
  - `report with verdict sets reviews[cycle]`
  - `timers are rebuilt from stage events`
  - `skips malformed and future-schema events` (state still built, `skipped.length === 2`)
  - `ledger replay applies updates in order`
- [x] **Step 2:** Run. Expected: FAIL.
- [x] **Step 3:** Implement as a pure reducer with no I/O.
- [x] **Step 4:** Run. Expected: PASS.
- [x] **Step 5:** Commit: `feat(store): replay events into UnitState`.

### Task 6: Local data and the working directory

**Files:**
- Create: `src/store/local.ts`, `src/store/workdir.ts`
- Modify: `src/store/paths.ts` (`localRoot`)
- Test: `test/store/workdir.test.ts`

**Interfaces:**
- Produces:

```ts
export function localRoot(env?: NodeJS.ProcessEnv): string;                   // HARNESS_LOCAL ?? <defaultHome>/.harness/local
export function workdirFor(env: NodeJS.ProcessEnv, ns: string, id: string): string; // <localRoot>/<ns>/<id>; creates reviews/, runs/, drafts/
export function readLocal(dir: string): { worktree: string | null };          // local.json, home-relative on disk
export function writeLocal(dir: string, data: { worktree: string | null }): void;
export const SHARED_DOCS: readonly string[];  // ['source.md','requirement.md','related.md','plan.md','digest.md'] plus /^reviews\/cycle-\d+\.json$/
export function materialize(storeRoot: string, workdir: string, state: UnitState): void; // copy latest doc per name; write history.md from state.history
export function captureDocs(storeRoot: string, workdir: string, state: UnitState): Array<{ name: string; content: string }>; // shared docs whose content differs from the materialized version
```

- [x] **Step 1: Write failing tests:**
  - `materialize writes the latest version of each doc`
  - `captureDocs returns only changed shared docs`
  - `captureDocs ignores drafts and pr-body.md`
  - `local.json round-trips worktree home-relative`
- [x] **Step 2:** Run. Expected: FAIL.
- [x] **Step 3:** Implement. Compare content by sha256. Keep the last materialized hashes in `<workdir>/.materialized.json`.
- [x] **Step 4:** Run. Expected: PASS.
- [x] **Step 5:** Commit: `feat(store): local working directory and doc capture`.

### Task 7: Unit store facade and the outgoing screen

**Files:**
- Create: `src/store/unit-store.ts`, `src/store/screen.ts`
- Modify: `src/store/units.ts` (re-export from the facade; keep `namespaceFor`), `src/registry/tools.ts` (`ToolContext` gains `actor?: Actor`)
- Test: `test/store/unit-store.test.ts`, `test/store/screen.test.ts`

**Interfaces:**
- Consumes: Tasks 1–6.
- Produces:

```ts
export interface LoadedUnit { id: string; dir: string; state: UnitState; ns: string }   // dir = workdir (unchanged meaning for readers)
export function loadUnit(ctx: ToolContext, id: string): LoadedUnit | null;              // readEvents → replayUnit → overlay readLocal → materialize
export function listUnitIds(storeRoot: string, ns: string): string[];
export function record(ctx: ToolContext, unit: { id: string; ns: string; dir: string }, drafts: EventDraft[], opts?: { message?: string }): LoadedUnit;
  // 1. captureDocs → append doc.written drafts  2. screenOutgoing(drafts+docs) — throws ScreenError
  // 3. appendEvents  4. return loadUnit(...)  (Task 13 adds claim enforcement here, Task 15 the sync kick)
export function createUnit(ctx: ToolContext, ns: string, id: string, created: UnitCreatedData, source: string | null): LoadedUnit;
export function screenOutgoing(texts: string[]): { ok: true } | { ok: false; findings: string[] };   // piiAudit over synthetic hunks + KEY_ASSIGNMENT/PEM from src/hooks/guards.ts (export them)
export class ScreenError extends Error { findings: string[] }
export function actorOf(ctx: ToolContext): Actor;  // ctx.actor ?? resolveActor(ctx.cwd, ctx.env)
```

- In team mode (`config.team.remote` set), `namespaceFor` returns `local/<sha256(email).slice(0,8)>/<dir>` for repos with no remote (§7.2).
- `makeCtx` in `test/helpers/ctx.ts` sets `actor: { email: 'harness@example.test', name: 'Harness Test', agent: 'test-agent', machine: 'm1' }`.

- [x] **Step 1: Write failing tests:**
  - `createUnit then loadUnit round-trips`
  - `record appends one commit and returns replayed state`
  - `record captures an agent-written plan.md as doc.written`
  - `record refuses a payload with a private key` (ScreenError)
  - `screen flags an email address in a run summary`
  - `team mode namespaces remoteless repos per person`
- [x] **Step 2:** Run. Expected: FAIL.
- [x] **Step 3:** Implement.
- [x] **Step 4:** Run. Expected: PASS.
- [x] **Step 5:** Commit: `feat(store): unit store facade with outgoing screen`.

### Task 8: Move unit, spec, pullreq and the flows onto `record`

**Files:**
- Modify: `src/tools/unit.ts`, `src/tools/spec.ts`, `src/tools/pullreq.ts`, `src/flows/aftercare.ts`, `src/flows/respond.ts`
- Test: the existing `test/tools/unit.test.ts`, `unit-conductor.test.ts`, `spec.test.ts`, `pullreq.test.ts`, `test/flows/*`

**Interfaces:**
- Consumes: Task 7 `record`, `createUnit`, `loadUnit`.
- Mapping (one draft per existing `writeState` and `appendHistory` pair):

| Call site | Drafts |
|---|---|
| `unit start` | `createUnit` (+ `source.md` doc) |
| `unit advance` / `route` move | `stage.advanced`, `history.note` |
| `unit report` | `report.recorded` |
| `unit answer` | `answers.recorded` |
| `unit link` | `field.set siblings` (one per unit) |
| `spec kind` / `spec pin` | `field.set kind` / `field.set source` |
| writes of `requirement.md`, `related.md` | remain file writes in `unit.dir`; captured by `record` |
| `pullreq record` | `pr.recorded` |
| `pullreq threads` | `pr.threads` |

- [x] **Step 1:** Update the existing tests' setup, which created units by writing `state.json` directly, to use `createUnit`. Add `unit start leaves exactly one unit.created event`.
- [x] **Step 2:** Run `npx vitest run test/tools/unit.test.ts test/tools/spec.test.ts test/tools/pullreq.test.ts test/flows`. Expected: FAIL.
- [x] **Step 3:** Replace the call sites per the table. Drop `writeState` imports from these files.
- [x] **Step 4:** Run the same command. Expected: PASS.
- [x] **Step 5:** Commit: `refactor(tools): unit, spec, pullreq record events`.

### Task 9: Move evidence, analyze, diffaudit, exec and vcs onto `record`

**Files:**
- Modify: `src/tools/{evidence,analyze,diffaudit,exec,vcs}.ts`
- Test: the existing tests for each

**Interfaces:**
- Mapping:

| Call site | Drafts |
|---|---|
| evidence, analyze and diffaudit records | `evidence.recorded` |
| `evidence synthesize` | `review.verdict` (it still writes `reviews/cycle-N.json` to `unit.dir`, captured) |
| `exec run` | `run.recorded`, with `summary` sliced to 300 chars and `log` relative to `unit.dir` |
| `vcs branch` | `field.set branch` |
| `vcs worktree` | `writeLocal(worktree)` + `field.set branch` |
| `vcs commit` | `commit.recorded` + `stage.advanced review` when it moves |
| `vcs cleanup` | `writeLocal(null)` + `field.set branch` |

- [x] **Step 1:** Add tests: `exec run stores a 300-char summary in the event and keeps the log local`, and `vcs worktree path never appears in the store` (grep the store root for the tmp path).
- [x] **Step 2:** Run the five test files. Expected: FAIL.
- [x] **Step 3:** Replace the call sites.
- [x] **Step 4:** Run. Expected: PASS.
- [x] **Step 5:** Commit: `refactor(tools): evidence, exec and vcs record events`.

### Task 10: Ledger, digest index and config on the new store

**Files:**
- Modify: `src/store/ledger.ts`, `src/store/index.ts`, `src/tools/{ledger,digest,recall,system}.ts`, `src/config/{schema,defaults,legacy}.ts`, `src/server.ts`, `test/helpers/ctx.ts`
- Delete: `src/store/history.ts` and `src/store/migrations.ts`, along with their tests
- Test: `test/tools/ledger.test.ts`, `digest.test.ts`, `recall.test.ts`, `test/config/load.test.ts`

**Interfaces:**
- `readLedger(root, ns)` replays `<ns>/ledger/*/events`. `addLedgerEntry(ctx, ns, entry)` records `ledger.added` with `newLedgerId()`. `updateLedgerEntry(ctx, ns, id, patch)` records `ledger.updated`. `nextLedgerId` is deleted.
- The digest index is written to `<localRoot>/../cache/digests.json` (`cacheRoot(env)`) and rebuilt when `storeHead` differs from the stamp stored in it. Digests themselves are docs (`digest.md`, captured).
- Config: `TeamSchema = { remote: string | null, path: string, poll_seconds: number, stale_after_minutes: number }`. The defaults are `{ remote: null, path: '~/.harness/team', poll_seconds: 30, stale_after_minutes: 120 }`. `vaultRoot(env, teamPath)`: `HARNESS_VAULT` wins.
- A `store:` key produces a config error: `"store" was replaced by "team" (see README "Team setup")`.

- [x] **Step 1: Write failing tests:**
  - `ledger ids from two actors never collide`
  - `ledger update replays onto the entry`
  - `digest index rebuilds after head changes`
  - `store key reports a pointer error`
  - `team defaults load`
- [x] **Step 2:** Run. Expected: FAIL.
- [x] **Step 3:** Implement. Then run `grep -rn "writeState\|appendHistory\|writeLedger" src`. Expected: matches only inside `src/store/`, or none.
- [x] **Step 4:** Run `npm run typecheck && npm test`. Expected: PASS.
- [x] **Step 5:** Run `npm run build && npm run check:dist`, then commit: `feat(store): ledger and digests on events; team config`.

---

## Phase 2: claims, status and the pre-start check

### Task 11: Claims and derived status

**Files:**
- Create: `src/team/claims.ts`
- Test: `test/team/claims.test.ts`

**Interfaces:**
- Produces:

```ts
export type UnitStatus = 'ready' | 'in_progress' | 'waiting_on_human' | 'blocked' | 'stale' | 'done';
export const STATUS_ORDER: readonly UnitStatus[];   // ready, in_progress, waiting_on_human, blocked, stale, done
export function lastActivity(state: UnitState, email: string, agent?: string): string | null;
export function isStale(state: UnitState, now: Date, staleMinutes: number): boolean;
export function claimRelation(state: UnitState, actor: Actor, now: Date, staleMinutes: number):
  'none' | 'mine' | 'mine_resume' | 'mine_parallel' | 'other_active' | 'other_stale';
  // mine: same email+agent; mine_resume: same email, holding agent idle > 15 min; mine_parallel: same email, holding agent active ≤ 15 min
export function deriveStatus(state: UnitState, others: Map<string, UnitState>, now: Date, staleMinutes: number): UnitStatus;
```

- The `deriveStatus` rules, first match wins (§7.4):
  1. `done`: stage is `wrap_up` and the latest wrap_up report is `done`.
  2. `waiting_on_human`: the latest report for the current stage and cycle is `blocked` with questions, and no `answers.recorded` follows it. Track this in replay as `state.awaiting_answer: boolean`.
  3. `blocked`: any `depends` entry whose unit isn't `done`, or `routeNext` returns `blocked` with no questions.
  4. `in_progress`: there's an active claim.
  5. `stale`: there's a claim, but it's stale.
  6. `ready`: anything else.

- [x] **Step 1: Write failing tests:** one per status rule, plus `same person new session after 16 min is mine_resume`, `same person new session after 5 min is mine_parallel`, and `claim stale after 121 min`.
- [x] **Step 2:** Run. Expected: FAIL.
- [x] **Step 3:** Implement. Add `awaiting_answer` to replay (Task 5 file).
- [x] **Step 4:** Run. Expected: PASS.
- [x] **Step 5:** Commit: `feat(team): claims and derived status`.

### Task 12: The pre-start check

**Files:**
- Create: `src/team/check.ts`
- Test: `test/team/check.test.ts`

**Interfaces:**
- Consumes: Task 11 and `clusterByOverlap` inputs from `src/conductor/cluster.ts` (the predicted `Files:` parsing it already uses).
- Produces:

```ts
export type WarningCode = 'claimed_by_other' | 'stale_claim' | 'same_person_parallel' | 'depends_unfinished' | 'file_overlap' | 'multiple_claims' | 'waiting_on_you';
export interface StartWarning { code: WarningCode; message: string; units: string[] }
export interface TeamView { units: Map<string, UnitState>; ns: string }      // every unit in the namespace, replayed
export function checkStart(unitId: string, actor: Actor, view: TeamView, now: Date, staleMinutes: number): StartWarning[];
export function ackToken(unitId: string, warnings: StartWarning[]): string;  // sha256(unitId + sorted codes + sorted units).slice(0,12)
export function editTimeWarnings(unitId: string, actor: Actor, view: TeamView, now: Date, staleMinutes: number): StartWarning[]; // only claimed_by_other / same_person_parallel / claim lost (§7.5)
```

- Message copy names people by display name. For example: "SIT-42 is claimed by Maria Lopez (active 4 min ago)." and "SIT-47 waits on SIT-42, which is in progress."

- [x] **Step 1: Write failing tests:** one per code; `no warnings for an unclaimed unit with no deps`; `ackToken is stable across warning order`; `editTimeWarnings ignores deps and overlap`.
- [x] **Step 2:** Run. Expected: FAIL.
- [x] **Step 3:** Implement.
- [x] **Step 4:** Run. Expected: PASS.
- [x] **Step 5:** Commit: `feat(team): pre-start check`.

### Task 13: Claim actions and claim enforcement in `record`

**Files:**
- Modify: `src/tools/unit.ts` (new actions), `src/store/unit-store.ts`, `skills/conductor/SKILL.md`, `skills/batch/SKILL.md`, `skills/_shared/standing-rules.md`, `src/flows/conductor.ts`
- Test: `test/tools/unit-claims.test.ts`

**Interfaces:**
- New `unit` actions:
  - `claim {id, acknowledge?}`
  - `release {id}`
  - `depend {id, on: string[]}`
  - `check {id}`, which is read-only and returns the warnings and the token
- `start` gains `acknowledge?` and claims after creating.
- When warnings exist and `acknowledge` is missing or doesn't match the current `ackToken`, the response is `fail('needs_confirmation', { id, warnings, acknowledge: token })` with the text "Ask the user before continuing:" followed by one bullet per warning. With a matching token, the code is recorded in `claim.taken.acknowledged`.
- `record` enforces the claim. For a draft type other than `answers.recorded`, `history.note` or `activity`, `claimRelation` must be `mine` or `mine_resume`. `mine_resume` adds a `claim.taken` for the new agent first. Anything else throws `ClaimRequiredError { warnings }`, which `dispatch` turns into the same `needs_confirmation` envelope.
- `unit answer` requires `actor.email === state.claim.email` (§5 D4).
- Wrap-up `done` adds `claim.released {reason: 'done'}`.
- Skill text: one standing rule saying that when a harness tool returns `needs_confirmation`, the agent shows the warnings to the user, waits for a decision, and repeats the call with `acknowledge` only if the user says to go ahead.

- [x] **Step 1: Write failing tests:**
  - `start claims the new unit`
  - `claim by a second actor returns needs_confirmation with warnings`
  - `claim with the token succeeds and records acknowledged codes`
  - `report from a non-holder returns needs_confirmation`
  - `same person resumes silently after 16 min`
  - `answer from a non-owner is refused`
  - `wrap_up done releases the claim`
  - `duplicate start of the same id becomes a claim attempt`
- [x] **Step 2:** Run. Expected: FAIL.
- [x] **Step 3:** Implement. Then run `npm run gen:tools` to refresh `docs/tools.md`.
- [x] **Step 4:** Run `npm run typecheck && npm test`. Expected: PASS (including `test/contracts/skills.test.ts` and the vocabulary lint).
- [x] **Step 5:** Build, then commit: `feat(unit): claims, release, depend, check with warn-and-wait`.

---

## Phase 3: git sync

### Task 14: Sync module

**Files:**
- Create: `src/team/sync.ts`
- Test: `test/team/sync.test.ts`, `test/helpers/team.ts` (new helper)

**Interfaces:**
- Produces:

```ts
export function fetchThrottled(root: string, opts?: { force?: boolean; throttleMs?: number; now?: () => Date }): { fetched: boolean; ok: boolean; detail: string };
  // stamp file <root>/.git/harness-fetch.stamp; `git pull --rebase -q` with GIT_TERMINAL_PROMPT=0, 10 s timeout; no remote → { fetched:false, ok:true, detail:'solo' }
export function pushWithRetry(root: string, opts?: { retries?: number; timeoutMs?: number }): { ok: boolean; pushed: boolean; detail: string };
  // push; on reject: withLock(write lock) { pull --rebase } then retry; never --force
export function pendingCount(root: string): number;            // `git rev-list --count @{u}..HEAD`, 0 when solo
export function kickBackgroundSync(root: string, cliPath: string): void;
  // if <root>/.git/harness-push.lock held → touch harness-push.dirty; else spawn detached `node <cliPath> team sync --quiet`
export function runSyncLoop(root: string): { ok: boolean; detail: string };   // under push lock: loop pushWithRetry while dirty flag present
```

- Test helper `makeTeam(n: number): { remote: string; machines: string[] }` creates a bare repo plus `n` clones with distinct `user.email`.

- [ ] **Step 1: Write failing tests:**
  - `push from two clones both land` (both append, both push, `readEvents` on a third clone sees 2)
  - `orders by commit order despite clock skew` (machine B's event has an `at` 10 min earlier but is pushed second; replay puts it second)
  - `fetch is throttled within 15 s`
  - `solo store reports skipped`
  - `pending count counts unpushed commits`
  - `never force-pushes` (spy on args)
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(team): git sync with rebase retry and fetch throttle`.

### Task 15: Wire sync into writes, claims and the server

**Files:**
- Modify: `src/store/unit-store.ts`, `src/tools/unit.ts`, `src/server.ts`, `src/team/claims.ts`
- Test: `test/team/sync-wiring.test.ts`

**Interfaces:**
- `record` calls `kickBackgroundSync` after committing. Tests inject `ctx.syncMode: 'inline' | 'background' | 'off'`; the default is `background`, and tests use `inline`.
- `unit claim` and `start` call `fetchThrottled({force: true})` before the check. After recording, they call `pushWithRetry` in the foreground. If the push fails, the claim is `tentative` (in the envelope data and text: "Claimed offline. Others can't see this claim until it syncs."). If the push succeeds, they replay. If an earlier `claim.taken` from another person now precedes ours with no release, they return `needs_confirmation` with `claimed_by_other` (we lost the race).
- `advance` also calls `fetchThrottled()`, unforced.
- `UnitState`-level `unsynced` is computed by the snapshot (Task 19) from `pendingCount` and which commits touch which units.
- `server.ts` gets `setInterval(() => fetchThrottled(root), poll_seconds*1000).unref()`.

- [ ] **Step 1: Write failing tests:**
  - `writes succeed offline and are marked unsynced` (remote path renamed away)
  - `claim offline is tentative`
  - `losing a claim race returns needs_confirmation` (two clones claim, B pushes first)
  - `background sync eventually pushes` (inline mode in test, assert remote has the commit)
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm run typecheck && npm test`. Expected: PASS.
- [ ] **Step 5:** Build, then commit: `feat(team): push on write, foreground claims, background fetch`.

---

## Phase 4: hooks

### Task 16: Session id handoff and the SessionStart summary

**Files:**
- Create: `src/team/session.ts`, `src/team/summary.ts`
- Modify: `src/team/identity.ts` (use `readSessionId`), `src/hooks/adapter.ts` (parse `session_id` and `SessionStart`), `src/hooks/index.ts`, `hooks/hooks.json`, `hooks/guard.mjs`
- Test: `test/team/session.test.ts`, `test/hooks/session-start.test.ts`

**Interfaces:**
- `writeSessionId(env, ppid: number, sessionId: string): void` writes `<localRoot>/sessions/<ppid>.json`. `readSessionId(env, ppid = process.ppid): string | null` reads it. The fallback order in `agentId` is: `HARNESS_SESSION_ID`, then the file, then `pid-<ppid>`.
- `teamSummary(ctx): string`. Example: "harness team: you hold SIT-42 (review). 2 questions wait on you (SIT-44). SIT-58 has a stale claim by Sam Ito. 3 events not synced yet." It returns an empty string when there's nothing to report.
- Add a `SessionStart` hook to `hooks/hooks.json` → `guard.mjs session_start`. It writes the session id (the hook's `process.ppid` is the Claude Code process, the same parent as the MCP server), runs `fetchThrottled`, and prints the summary as `additionalContext`.
- [ ] **Step 0: Verify against a live install** before you write any code. Install the plugin locally (`claude plugin install` from the repo path), start a session, and confirm that the SessionStart hook's `process.ppid` equals the MCP server's `process.ppid`. Log both to `/tmp/harness-ppid.log`, then remove the logging. If they differ, use the `session_id` that hooks receive and set `HARNESS_SESSION_ID` through the `.mcp.json` `env` if Claude Code exposes it there. Record which mechanism worked in the commit message.
- [ ] **Step 1: Write failing tests:**
  - `session id written by hook is read by server for the same ppid`
  - `summary lists held claims, waiting questions, stale claims and unsynced count`
  - `summary is empty with nothing to report`
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Build, then commit: `feat(hooks): session id handoff and team summary at session start`.

### Task 17: The `ask` hook, heartbeats and the Stop line

**Files:**
- Modify: `src/hooks/guards.ts`, `src/hooks/adapter.ts` (`renderAsk`), `src/hooks/index.ts`, `hooks/hooks.json`, `hooks/guard.mjs`
- Test: `test/hooks/ask.test.ts`

**Interfaces:**
- `renderAsk(reason: string): Decision` → stdout `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask","permissionDecisionReason":reason}}`, exit 0.
- `hooks.json` gains two more `PreToolUse` matchers:
  - `Edit|Write|MultiEdit` → `pre-edit`
  - `mcp__.*harness.*__unit` → `pre-unit`. Confirm the real tool name in the Task 16 Step 0 session and pin it.
- `pre-bash` also handles `git commit`.
- Guards:
  - `pre-edit` and `git commit`: when the cwd's unit (from the branch) has `editTimeWarnings`, return ask.
  - `pre-unit` for `start`, `claim` and `advance` without a valid `acknowledge`: when `checkStart` is non-empty, return ask.
  - Every guard reads the local clone only and never fetches.
- Heartbeat: any guard run for a unit the actor holds records `activity` when its last event from this agent is more than 15 min old.
- Stop line: `SIT-42 · review · cycle 1 · thorough · branch · held by you · 2 unsynced`.

- [ ] **Step 1: Write failing tests:**
  - `edit in a unit held by someone else asks`
  - `edit in own unit is silent`
  - `edit with only acknowledged deps is silent`
  - `unit start with warnings and no token asks`
  - `heartbeat records activity after 16 min and not after 5`
  - `guards never run git fetch` (spy)
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm run typecheck && npm test`. Expected: PASS.
- [ ] **Step 5:** Build, then commit: `feat(hooks): ask on conflicting work, heartbeats`.

---

## Phase 5: CLI and board

### Task 18: CLI and team commands

**Files:**
- Create: `src/cli.ts`
- Modify: `package.json` (`"bin": { "harness": "dist/cli.js" }`; `files` adds `board`)
- Test: `test/cli/team.test.ts`

**Interfaces:**
- `main(argv: string[], env, io: { out(s: string): void; err(s: string): void }): Promise<number>`. It uses manual argv parsing with no dependencies.
- Commands:
  - `team init <remote>`: refuses a non-empty remote that has no `harness-team.yaml`. On an empty remote it runs `ensureStore` and pushes.
  - `team join <remote>`: clones into `team.path`.
  - Both `init` and `join` write `team.remote` and `team.path` into the user config file (`HARNESS_CONFIG` or `~/.harness/config.yaml`), preserving its other keys through the `yaml` Document API.
  - `team sync [--quiet]` runs `runSyncLoop`.
  - `team status` prints `teamSummary`.
  - `board …` comes in Task 20 and `demo` in Task 22.
- `team join` refuses without an email, using the Task 1 message.

- [ ] **Step 1: Write failing tests:**
  - `init on an empty bare repo pushes harness-team.yaml`
  - `join clones and writes team.remote to the user config`
  - `join refuses without an email`
  - `init refuses a repo that is not a team store`
  - `unknown command prints usage and exits 2`
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Build, then commit: `feat(cli): harness team init, join, sync, status`.

### Task 19: Board snapshot

**Files:**
- Create: `src/board/snapshot.ts`
- Test: `test/board/snapshot.test.ts`

**Interfaces:**
- Produces:

```ts
export interface Card { id: string; project: string; title: string; status: UnitStatus; stage: StageName; stageIndex: number; cycle: number;
  owner: { email: string; name: string } | null; lastActivityAt: string | null; signal: string | null; acknowledged: string[]; unsynced: boolean }
export interface Snapshot { team: string | null; syncedAt: string | null; syncError: string | null; intervalSeconds: number;
  projects: Array<{ ns: string; counts: Record<UnitStatus, number> }>; cards: Card[]; people: Array<{ email: string; name: string }>; skipped: number }
export function buildSnapshot(storeRoot: string, opts: { now: Date; staleMinutes: number; doneDays?: number }): Snapshot;  // doneDays default 14
```

- `title` is the first `# ` heading of the latest `requirement.md` doc, else `source.ref`, else the id.
- `signal`, in priority order:
  - `"N questions"`
  - `"Waits on X"`
  - the latest verdict in words (`"Review says ship"`, `"Review wants changes"`)
  - `"Not synced yet"`
  - `null`
- People are named by the latest `actor.name` seen for each email.

- [ ] **Step 1: Write failing tests:**
  - `cards carry derived status and owner name`
  - `done older than 14 days is left out`
  - `counts per project per status`
  - `title comes from requirement heading`
  - `unknown events are counted in skipped and the snapshot still builds`
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(board): snapshot builder`.

### Task 20: Board server and command

**Files:**
- Create: `src/board/server.ts`
- Modify: `src/cli.ts` (`board [--port N] [--no-open] [--interval S] [--json] [--project NS] [--all]`)
- Test: `test/board/server.test.ts`

**Interfaces:**
- `startBoard(opts: { storeRoot: string; boardDir: string; port: number; intervalSeconds: number; staleMinutes: number }): Promise<{ url: string; close(): Promise<void> }>`. It binds `127.0.0.1` and tries ports `port..port+20`.
- Routes:
  - `GET /` serves `index.html`. `GET /board.css` and `GET /board.js` serve those files. Anything else returns 404.
  - `GET /api/snapshot` returns the last `Snapshot`.
  - `POST /api/refresh` runs `fetchThrottled({force: true})` and rebuilds the snapshot.
  - Any other method returns 405.
- A pull timer fetches and rebuilds every `intervalSeconds`. A failed pull sets `syncError` and keeps the previous `syncedAt`.
- `--json` prints `buildSnapshot` and exits.
- The opener runs `open` on darwin and `xdg-open` elsewhere, unless `--no-open` is given.
- The initial hash is `#/project/<ns>` when run inside a repo that has units, else `#/`. The command passes it to the opener's URL.

- [ ] **Step 1: Write failing tests:**
  - `serves the page and the snapshot`
  - `binds only to 127.0.0.1` (address check)
  - `refresh fetches and rebuilds`
  - `unreachable remote sets syncError and keeps serving`
  - `next free port when 4477 is taken`
  - `--json prints a snapshot`
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Build, then commit: `feat(board): local server and harness board command`.

### Task 21: Board page

**Files:**
- Create: `board/index.html`, `board/board.css`, `board/board.js`
- Test: `test/board/page.test.ts` (static checks) plus a manual browser pass

**Interfaces:**
- Consumes: the Task 19 `Snapshot` JSON from `/api/snapshot`, and `POST /api/refresh`.
- Before writing any markup, invoke the `frontend-design:frontend-design` skill (a CLAUDE.md requirement). Follow §7.6 for everything visual:
  - Views are hash routes: `#/` (Projects), `#/project/<ns>`, `#/people`, `#/people/<ns>`.
  - Column order follows `STATUS_ORDER`. "Waiting on owner" is the label for `waiting_on_human`.
  - Cards carry the six-dot stage strip (the one memorable element) and the signal line.
  - A side panel shows the timeline. It fetches `GET /api/unit/<ns>/<id>`; add that route to Task 20's server, returning the replayed history lines.
  - The header reads "Updated N seconds ago", plus a "Refresh now" button.
  - The palette hex values and the `ui-rounded` / `system-ui` type stack come verbatim from §7.6, with dark mode via `prefers-color-scheme`.
  - Columns stack below 700 px.
  - Motion is limited to the panel slide and a changed-card highlight, and both respect `prefers-reduced-motion`.
  - Copy: the error banner "Couldn't reach the team repo. Showing data from HH:MM. Retrying every 30 seconds." and the empty state "No work here yet. Start a unit from Claude Code with /harness:conductor."
  - The page polls every 10 s and on `visibilitychange`.
- Plain ES module with no dependencies. It renders the DOM through `textContent`/`createElement`, never `innerHTML` with snapshot strings, because those strings are teammate-authored.

- [ ] **Step 1: Write failing static tests:**
  - `page references no external origins` (no `http` in `src=`/`href=`/`@import`)
  - `board.js never assigns innerHTML`
  - `css defines the six status colors from the spec`
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Build the page.
- [ ] **Step 4:** Run the tests. Expected: PASS. Then open the board with `harness demo --keep` (Task 22). If Task 22 isn't done yet, use a snapshot fixture served through `startBoard`. Check all three views, the card panel, keyboard focus, dark mode and a 375 px width with the Playwright MCP tools, taking screenshots and fixing what looks off.
- [ ] **Step 5:** Commit: `feat(board): projects, project board and people views`.

---

## Phase 6: setup, demo and docs

### Task 22: `harness demo`

**Files:**
- Create: `src/demo/run.ts`
- Modify: `src/cli.ts`
- Test: `test/demo/demo.test.ts`

**Interfaces:**
- `runDemo(opts: { keep: boolean; open: boolean; io }): Promise<{ remote: string; machines: string[]; url: string | null }>` creates a temp bare remote plus two clones with identities `Ada Example <ada@example.test>` and `Ben Example <ben@example.test>`. It sets `HARNESS_VAULT` and `HARNESS_IDENTITY` per step, never touching `~/.harness`. The scripted flow:
  1. Ada starts and claims DEMO-1.
  2. Ben tries to claim DEMO-1, and the demo prints the warnings.
  3. Ben starts DEMO-2, which depends on DEMO-1.
  4. Ada reports blocked with a question.
  5. Ada answers.
  6. Ada advances DEMO-1 to done.
- Each step prints one plain sentence. At the end, unless `open` is false, it starts the board on Ada's clone and prints the URL.

- [ ] **Step 1: Write failing tests:** `demo ends with DEMO-1 done and DEMO-2 ready` (run with `open: false`), and `demo leaves the real home untouched`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Build, then commit: `feat(cli): harness demo`.

### Task 23: Doctor, README, blueprint and changelog

**Files:**
- Modify: `src/system/doctor.ts`, `README.md`, `docs/blueprint.md` (§2, §4), `docs/README.md`, `CHANGELOG.md`, `docs/tools.md` (via `npm run gen:tools`)
- Test: `test/tools/system.test.ts`

**Interfaces:**
- `DoctorReport.vault` is replaced by `team: { path: string; remote: string | null; identity: { email: string | null; name: string | null }; pending: number; lastFetch: string | null; lockHeld: boolean }`. It renders a "Team" section.

- [ ] **Step 1:** Write failing test: `doctor reports team remote, identity, pending and lock`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement the doctor change. Then update the docs:
  - README gets a "Team setup" section with the commands from §7.7 and a "Board" section.
  - The README status line and blueprint §2 change from "makes no network calls" to "talks to the network only to sync the team store with git; never calls trackers, code hosts or chat".
  - Blueprint §4 describes the event store.
  - CHANGELOG gets an "Unreleased" entry with **Breaking: new store layout, `store:` replaced by `team:`, no import of old vaults**.
- [ ] **Step 4:** Run `npm run typecheck && npm test && npm run build && npm run check:dist`. Expected: all PASS, including the vocabulary lint.
- [ ] **Step 5:** Commit: `docs: team setup, board, and the network rule`.

---

## Spec coverage check

| Spec | Tasks |
|---|---|
| §2.1 shared state, §5 D5 | 2, 4–10 |
| §2.2 safe concurrency, §7.3 lock | 3, 4, 14, 15 |
| §2.3 and §7.5 pre-start check | 12, 13, 17 |
| §2.4 and §7.6 board | 19, 20, 21 |
| §2.5 and §7.7 setup and demo | 18, 22, 23 |
| §7.2 duplicate creation, namespaces, documents | 5, 6, 7 |
| §7.4 and §7.4a claims, status | 11, 13, 15 |
| §7.8 safety | 7, 14 (no force), 21 (no innerHTML) |
| §5 D1 network rule wording | 23 |
| §5 D7 identity, names | 1, 16, 19 |
| §5 D9 no import | 10 (pointer error, migrations deleted) |
