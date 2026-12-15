import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, type LoadedConfig } from '../config/load.js';
import { currentBranch } from '../git/exec.js';
import type { ToolContext } from '../registry/tools.js';
import { startUnitId } from '../store/ids.js';
import { isSafeId } from '../store/local.js';
import { vaultRoot } from '../store/paths.js';
import type { SourceKind, UnitState } from '../store/state.js';
import { heartbeatDue, loadUnit, recordHeartbeat, toolNamespace } from '../store/unit-store.js';
import {
  asksUser, checkStart, editTimeWarnings, holderName, idText, unfinishedDependencies, type StartWarning, type TeamView,
} from '../team/check.js';
import { claimRelation, staleMinutesOf } from '../team/claims.js';
import { resolveActor, type Actor } from '../team/identity.js';
import { hookParentPid } from '../team/session.js';
import { pendingEvents } from '../team/sync.js';
import { loadTeamView } from '../team/view.js';
import type { SyncMode } from '../team/wiring.js';
import type { HookPayload } from './adapter.js';
import { shouldAsk, type AskTrigger } from './ask.js';
import { resolveUnitRecord, type ResolvedUnit } from './resolve-unit.js';

// The team side of the hooks (§7.4, §7.5): ask before conflicting work, record heartbeats, and the Stop line's
// holder and sync state. Every step reads the local clone only and never fetches. Anything missing or broken (no
// identity, no store, no unit, a bad config) makes a step say nothing; none of it ever fails a hook.

export interface TeamDeps {
  env: NodeJS.ProcessEnv;
  now: () => Date;
  vault?: string;
  config?: LoadedConfig;
  /** How a heartbeat's commit syncs; `background` (a detached push) when absent. */
  syncMode?: SyncMode;
}

/** The longest reason an ask shows; each warning in it is capped already. */
const MAX_REASON = 2000;

/** The calls of the unit tool that take an acknowledge token (R62, R65). */
const TOKEN_CALLS: readonly AskTrigger[] = ['start', 'claim', 'advance', 'depend'];
const SOURCE_KINDS: readonly SourceKind[] = ['ticket', 'pr', 'url', 'file', 'conversation', 'text'];

/** Run a step; any failure means "nothing to say". */
function soft<T>(fallback: T, step: () => T): T {
  try {
    return step();
  } catch {
    return fallback;
  }
}

/** The acting person and session, as the hook sees them: the payload's session id, else the session file (R36). */
function hookActor(cwd: string, payload: HookPayload, env: NodeJS.ProcessEnv): Actor {
  const ppid = hookParentPid(env);
  return resolveActor(cwd, env, payload.sessionId ? { sessionId: payload.sessionId, ppid } : { ppid });
}

/** The config and store a hook reads, or null when there is no store. */
function storeOf(cwd: string, deps: TeamDeps): { config: LoadedConfig; vault: string } | null {
  const config = deps.config ?? loadConfig({ cwd, env: deps.env });
  const vault = deps.vault ?? vaultRoot(deps.env, config.config.team?.path);
  return fs.existsSync(path.join(vault, '.git')) ? { config, vault } : null;
}

/** Who acts on which unit, from the branch checked out at `dir`. */
export interface TeamAt {
  unit: ResolvedUnit;
  actor: Actor;
  config: LoadedConfig;
  vault: string;
  dir: string;
}

/** The unit whose branch is checked out at `dir`, with who is acting; null when any part is missing. */
export function teamAt(dir: string, payload: HookPayload, deps: TeamDeps): TeamAt | null {
  return soft(null, () => {
    if (!currentBranch(dir)) return null; // outside a repo or detached: no unit, and nothing more is read
    const store = storeOf(dir, deps);
    if (!store) return null;
    const actor = hookActor(dir, payload, deps.env);
    const unit = resolveUnitRecord(dir, store.vault, deps.env, store.config, actor);
    return unit ? { unit, actor, dir, ...store } : null;
  });
}

function toolContext(cwd: string, actor: Actor, config: LoadedConfig, vault: string, deps: TeamDeps): ToolContext {
  return { cwd, env: deps.env, config, vault, root: '', now: deps.now, actor, syncMode: deps.syncMode ?? 'background' };
}

/**
 * Record a heartbeat when the actor holds this unit in this session and was last active on it more than 15 min
 * ago (§7.4). Decided on the state already read, then again under the write lock, which is never waited for.
 * Never fails the hook.
 */
export function heartbeat(cwd: string, unit: { id: string; ns: string; state: UnitState }, actor: Actor, config: LoadedConfig, vault: string, deps: TeamDeps): void {
  if (!heartbeatDue(unit.state, actor, deps.now())) return;
  soft(false, () => recordHeartbeat(toolContext(cwd, actor, config, vault, deps), unit));
}

/** The text the person sees: the warnings that ask, then the question. */
function reason(lead: string, warnings: StartWarning[], question: string): string {
  const text = `harness: ${lead}${warnings.filter(asksUser).map((w) => w.message).join(' ')} ${question}`;
  return text.length > MAX_REASON ? `${text.slice(0, MAX_REASON - 1)}…` : text;
}

/** Ask before an edit or commit in a unit someone else (or your other active session) holds now (§7.5). */
export function claimAsk(t: TeamAt, on: 'edit' | 'commit', deps: TeamDeps): string | null {
  const now = deps.now();
  const stale = staleMinutesOf(t.config.config);
  const { id, state, ns } = t.unit;
  const view: TeamView = { units: new Map([[id, state]]), ns, files: new Map() }; // the one unit, nothing else
  const warnings = editTimeWarnings(id, t.actor, view, now, stale);
  const relation = claimRelation(state, t.actor, now, stale);
  if (!shouldAsk({ on, warnings, relation, carriesToken: false })) return null;
  return reason('', warnings, `Allow this ${on} anyway?`);
}

/** The deepest folder of `file` that exists (an edit may create the folders below it). */
function nearestDir(file: string): string | null {
  let dir = path.dirname(file);
  for (;;) {
    if (fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/** Edit, Write and MultiEdit: heartbeat, and ask when the file's unit is held by someone else now. */
export function preEdit(payload: HookPayload, deps: TeamDeps): string | null {
  return soft(null, () => {
    if (!payload.filePath) return null;
    const dir = nearestDir(path.resolve(payload.cwd, payload.filePath));
    const t = dir ? teamAt(dir, payload, deps) : null;
    if (!t) return null;
    heartbeat(t.dir, t.unit, t.actor, t.config, t.vault, deps);
    return claimAsk(t, 'edit', deps);
  });
}

const ARG = String.raw`(?:"([^"]*)"|'([^']*)'|([^\s;&|'"]+))`;
const LEADING_CD = new RegExp(String.raw`^\s*cd\s+${ARG}\s*(?:&&|;)`);
const GIT_DASH_C = new RegExp(String.raw`\bgit\s+(?:-(?!C\b)\S+\s+)*-C\s+${ARG}`);

/**
 * Where a shell command's git runs: the payload's cwd, moved by a leading `cd <dir> &&` (or `;`), then by
 * `git -C <dir>`. The usual case is a session in the main checkout committing in a sibling worktree.
 */
export function commandDir(command: string, cwd: string): string {
  let dir = cwd;
  const cd = LEADING_CD.exec(command);
  if (cd) dir = path.resolve(dir, cd[1] ?? cd[2] ?? cd[3]!);
  const c = GIT_DASH_C.exec(command);
  if (c) dir = path.resolve(dir, c[1] ?? c[2] ?? c[3]!);
  return dir;
}

/**
 * Bash: heartbeat for the unit where the command runs, and for `git commit`, ask as for an edit. `atCwd` is what the
 * other guards already read for the payload's cwd (its config, store and unit), reused when the command runs there.
 */
export function preBashTeam(
  payload: HookPayload,
  commit: boolean,
  deps: TeamDeps,
  atCwd?: { config: LoadedConfig; vault: string; unit: ResolvedUnit | null },
): string | null {
  return soft(null, () => {
    const dir = commandDir(payload.command ?? '', payload.cwd);
    const here = atCwd && path.resolve(dir) === path.resolve(payload.cwd);
    if (here && !atCwd.unit) return null; // no unit where the command runs: nothing more to read
    const t = here
      ? { unit: atCwd.unit!, actor: hookActor(dir, payload, deps.env), config: atCwd.config, vault: atCwd.vault, dir }
      : teamAt(dir, payload, deps); // another checkout may have its own config
    if (!t) return null;
    heartbeat(t.dir, t.unit, t.actor, t.config, t.vault, deps);
    return commit ? claimAsk(t, 'commit', deps) : null;
  });
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** The unit a unit tool call is about, derived the way the engine does for start; null when it names none. */
function callUnitId(action: string, input: Record<string, unknown>): string | null {
  if (action !== 'start') return str(input.id) ?? null;
  const source = str(input.source) as SourceKind | undefined;
  if (!source || !SOURCE_KINDS.includes(source)) return null;
  const parts = { source, ref: str(input.ref), id: str(input.id), text: str(input.text) };
  return startUnitId(Object.fromEntries(Object.entries(parts).filter(([, v]) => v !== undefined)) as Parameters<typeof startUnitId>[0]);
}

/** depend's check: the unfinished dependencies the call adds (R62). Nothing for input the tool would refuse. */
function dependWarnings(id: string, input: Record<string, unknown>, view: TeamView, now: Date, stale: number): StartWarning[] {
  const on = input.on;
  if (!Array.isArray(on) || !on.every((d): d is string => typeof d === 'string' && isSafeId(d)) || on.includes(id)) return [];
  const recorded = view.units.get(id)?.depends ?? [];
  const added = [...new Set(on)].filter((d) => !recorded.includes(d));
  return unfinishedDependencies(id, added, view, now, stale);
}

/**
 * The unit tool: heartbeat for the unit the call names, and for start, claim, advance and depend calls that carry an
 * acknowledge token, ask with the engine's own check and id derivation (R65). A call without a token reads one unit
 * at most; one with a token reads the namespace, as the engine does.
 */
export function preUnit(payload: HookPayload, deps: TeamDeps): string | null {
  return soft(null, () => {
    const input = payload.toolInput ?? {};
    const action = str(input.action) ?? '';
    const id = callUnitId(action, input);
    if (!id || !isSafeId(id)) return null;
    const store = storeOf(payload.cwd, deps);
    if (!store) return null;
    const { config, vault } = store;
    const actor = hookActor(payload.cwd, payload, deps.env);
    const nsCtx = { cwd: payload.cwd, env: deps.env, config, actor, vault };
    const ns = toolNamespace(nsCtx);
    const acknowledge = str(input.acknowledge);
    const on = TOKEN_CALLS.find((a) => a === action);
    if (!on || !acknowledge?.trim()) {
      const unit = loadUnit(nsCtx, id, { materialize: false, ns });
      if (unit) heartbeat(payload.cwd, unit, actor, config, vault, deps);
      return null;
    }
    const now = deps.now();
    const stale = staleMinutesOf(config.config);
    const view = loadTeamView(nsCtx, { ns });
    const state = view.units.get(id);
    if (state) heartbeat(payload.cwd, { id, ns, state }, actor, config, vault, deps);
    const warnings = on === 'depend' ? dependWarnings(id, input, view, now, stale) : checkStart(id, actor, view, now, stale);
    const relation = state ? claimRelation(state, actor, now, stale) : 'none';
    if (!shouldAsk({ on, warnings, relation, carriesToken: true })) return null;
    return reason(`the agent wants to go on with unit ${on} for ${idText(id)} despite these warnings: `, warnings, 'Allow it only if you agreed to go ahead.');
  });
}

/** The Stop line's holder part: you, your other session, the holder's name, or unclaimed. */
function holderPart(state: UnitState, actor: Actor | null): string {
  const claim = state.claim;
  if (!claim) return 'unclaimed';
  if (actor && claim.email === actor.email) return claim.agent === actor.agent ? 'held by you' : 'held by you in another session';
  return `held by ${holderName(claim)}`;
}

/** What the Stop line adds after the status: who holds the unit, and this unit's events not synced yet. */
export function stopTeamParts(cwd: string, payload: HookPayload, unit: ResolvedUnit, vault: string, env: NodeJS.ProcessEnv): string[] {
  const actor = soft<Actor | null>(null, () => hookActor(cwd, payload, env));
  const unsynced = soft(0, () => pendingEvents(vault, path.posix.join(unit.ns, 'units', unit.id)));
  return [holderPart(unit.state, actor), ...(unsynced > 0 ? [`${unsynced} unsynced`] : [])];
}
