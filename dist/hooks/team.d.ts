import { type LoadedConfig } from '../config/load.js';
import { type UnitState } from '../store/state.js';
import { type Actor } from '../team/identity.js';
import type { SyncMode } from '../team/wiring.js';
import type { HookPayload } from './adapter.js';
import { type ResolvedUnit } from './resolve-unit.js';
export interface TeamDeps {
    env: NodeJS.ProcessEnv;
    now: () => Date;
    vault?: string;
    config?: LoadedConfig;
    /** How a heartbeat's commit syncs; `background` (a detached push) when absent. */
    syncMode?: SyncMode;
}
/** The reason shown when a token call cannot be checked (R85): the person decides, never the agent alone. */
export declare const CANNOT_CHECK = "harness: Confirm before continuing: the harness could not check this call.";
/** Who acts on which unit, from the branch checked out at `dir`. */
export interface TeamAt {
    unit: ResolvedUnit;
    actor: Actor;
    config: LoadedConfig;
    vault: string;
    dir: string;
}
/** The unit whose branch is checked out at `dir`, with who is acting; null when any part is missing. */
export declare function teamAt(dir: string, payload: HookPayload, deps: TeamDeps): TeamAt | null;
/**
 * Record a heartbeat when the actor holds this unit in this session and was last active on it more than 15 min
 * ago (§7.4). Decided on the state already read, then again under the write lock, which is never waited for.
 * Never fails the hook.
 */
export declare function heartbeat(cwd: string, unit: {
    id: string;
    ns: string;
    state: UnitState;
}, actor: Actor, config: LoadedConfig, vault: string, deps: TeamDeps): void;
/** Ask before an edit or commit in a unit someone else (or your other active session) holds now (§7.5). */
export declare function claimAsk(t: TeamAt, on: 'edit' | 'commit', deps: TeamDeps): string | null;
/** Edit, Write and MultiEdit: heartbeat, and ask when the file's unit is held by someone else now. */
export declare function preEdit(payload: HookPayload, deps: TeamDeps): string | null;
/**
 * Where a shell command's git commit runs, if it has one (m1, m6). Walks the simple commands in order: a `cd <dir>`
 * (inside a `( … )` subshell too) moves the directory; a `git [options] commit` is a commit when `commit` is git's
 * subcommand (not `commit-tree`, not an option's value), and that command's own `-C <dir>` moves it further.
 * `-c <value>` pairs are skipped. Leading `NAME=value` words and wrappers (`sudo`, `env`, `time`, `command`, `!`,
 * `then` and the like) are skipped, git is also found by path (`/usr/bin/git`), and `&` separates commands.
 * `dir` is where the commit runs, or where the last `cd` left the command. pushd, `env -C` and --git-dir are not
 * followed.
 */
export declare function commandTarget(command: string, cwd: string): {
    dir: string;
    commit: boolean;
};
/**
 * Bash: heartbeat for the unit where the command runs, and for `git commit`, ask as for an edit. `atCwd` is what the
 * other guards already read for the payload's cwd (its config, store and unit), reused when the command runs there.
 */
export declare function preBashTeam(payload: HookPayload, deps: TeamDeps, atCwd?: {
    config: LoadedConfig;
    vault: string;
    unit: ResolvedUnit | null;
}): string | null;
/**
 * The unit tool: heartbeat for the unit the call names, and for start, claim, advance and depend calls that carry an
 * acknowledge token, ask with the engine's own check and id derivation (R65). A call without a token reads one unit
 * at most and fails open (silent); one with a token reads the namespace, as the engine does, and fails closed: when
 * any part cannot be checked (no id, no repo, no store, no such unit, an error), it asks (R85).
 */
export declare function preUnit(payload: HookPayload, deps: TeamDeps): string | null;
/** What the Stop line adds after the status: who holds the unit, and this unit's events not synced yet. */
export declare function stopTeamParts(cwd: string, payload: HookPayload, unit: ResolvedUnit, store: {
    vault: string;
    config: LoadedConfig;
}, deps: Pick<TeamDeps, 'env' | 'now'>): string[];
