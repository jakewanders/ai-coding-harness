import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../config/load.js';
import { DEFAULTS } from '../config/defaults.js';
import { gitRoot } from '../git/exec.js';
import { vaultRoot } from '../store/paths.js';
import { staleMinutesOf } from '../team/claims.js';
import { resolveActor } from '../team/identity.js';
import { hookParentPid, writeSessionId } from '../team/session.js';
import { teamSummary } from '../team/summary.js';
import { fetchThrottled, pendingCount, syncRefusal } from '../team/sync.js';
import { loadTeamView } from '../team/view.js';
import { hasOrigin } from '../team/wiring.js';
/** Run one step; a failure counts as "nothing to say" so the session always starts. */
function soft(fallback, step) {
    try {
        return step();
    }
    catch {
        return fallback;
    }
}
/**
 * The SessionStart hook: record the session id for the MCP server (first, whatever else fails), fetch the team
 * store (throttled, bounded by the network timeout), then summarize the current repo for this person. Never creates
 * a store, never throws: outside a repo, with no identity, no store, a broken config or no network, the summary just
 * says less.
 */
export async function runSessionStart(payload, deps) {
    const { env } = deps;
    const sessionId = payload.sessionId;
    const ppid = hookParentPid(env);
    if (sessionId)
        soft(undefined, () => writeSessionId(env, ppid, sessionId));
    const config = soft(null, () => loadConfig({ cwd: payload.cwd, env }));
    const teamConfig = config?.config.team;
    const vault = soft(null, () => vaultRoot(env, teamConfig?.path));
    const joined = vault !== null && soft(false, () => hasOrigin(vault));
    if (joined)
        soft(null, () => fetchThrottled(vault));
    const sessionOpts = sessionId ? { sessionId, ppid } : { ppid };
    const actor = soft(null, () => resolveActor(payload.cwd, env, sessionOpts));
    const inRepo = soft(false, () => gitRoot(payload.cwd) !== null);
    const hasStore = vault !== null && fs.existsSync(path.join(vault, '.git'));
    const view = actor && inRepo && hasStore && config
        ? soft(null, () => loadTeamView({ cwd: payload.cwd, env, config, actor, vault }, { files: false }))
        : null;
    const summary = soft('', () => teamSummary({
        view,
        actor,
        now: deps.now(),
        staleMinutes: config ? staleMinutesOf(config.config) : DEFAULTS.team.stale_after_minutes,
        unsynced: joined ? soft(0, () => pendingCount(vault)) : 0,
        notJoined: Boolean(teamConfig?.remote) && !joined,
        syncProblem: joined ? soft(null, () => syncRefusal(vault)) : null,
    }));
    return { summary };
}
