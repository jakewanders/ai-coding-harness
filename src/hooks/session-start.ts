import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, type LoadedConfig } from '../config/load.js';
import { DEFAULTS } from '../config/defaults.js';
import { gitRoot } from '../git/exec.js';
import { vaultRoot } from '../store/paths.js';
import type { TeamView } from '../team/check.js';
import { staleMinutesOf } from '../team/claims.js';
import { resolveActor, type Actor } from '../team/identity.js';
import { hookParentPid, writeSessionId } from '../team/session.js';
import { teamSummary } from '../team/summary.js';
import { fetchThrottled, pendingCount, syncRefusal } from '../team/sync.js';
import { loadTeamView } from '../team/view.js';
import { hasOrigin } from '../team/wiring.js';
import type { HookPayload } from './adapter.js';
import type { GuardDeps } from './guards.js';

/** Run one step; a failure counts as "nothing to say" so the session always starts. */
function soft<T>(fallback: T, step: () => T): T {
  try {
    return step();
  } catch {
    return fallback;
  }
}

/**
 * The SessionStart hook: record the session id for the MCP server (first, whatever else fails), fetch the team
 * store (throttled, bounded by the network timeout), then summarize the current repo for this person. Never creates
 * a store, never throws: outside a repo, with no identity, no store, a broken config or no network, the summary just
 * says less.
 */
export async function runSessionStart(payload: HookPayload, deps: Pick<GuardDeps, 'env' | 'now'>): Promise<{ summary: string }> {
  const { env } = deps;
  const sessionId = payload.sessionId;
  const ppid = hookParentPid(env);
  if (sessionId) soft(undefined, () => writeSessionId(env, ppid, sessionId));

  const config = soft<LoadedConfig | null>(null, () => loadConfig({ cwd: payload.cwd, env }));
  const teamConfig = config?.config.team;
  const vault = soft<string | null>(null, () => vaultRoot(env, teamConfig?.path));
  const joined = vault !== null && soft(false, () => hasOrigin(vault));
  if (joined) soft(null, () => fetchThrottled(vault));

  const sessionOpts = sessionId ? { sessionId, ppid } : { ppid };
  const actor = soft<Actor | null>(null, () => resolveActor(payload.cwd, env, sessionOpts));
  const inRepo = soft(false, () => gitRoot(payload.cwd) !== null);
  const hasStore = vault !== null && fs.existsSync(path.join(vault, '.git'));
  const view = actor && inRepo && hasStore && config
    ? soft<TeamView | null>(null, () => loadTeamView({ cwd: payload.cwd, env, config, actor, vault }, { files: false }))
    : null;

  const summary = soft('', () => teamSummary({
    view,
    actor,
    now: deps.now(),
    staleMinutes: config ? staleMinutesOf(config.config) : DEFAULTS.team!.stale_after_minutes!,
    unsynced: joined ? soft(0, () => pendingCount(vault)) : 0,
    notJoined: Boolean(teamConfig?.remote) && !joined,
    syncProblem: joined ? soft<string | null>(null, () => syncRefusal(vault)) : null,
  }));
  return { summary };
}
