import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../config/load.js';
import { currentBranch, gitRoot } from '../git/exec.js';
import { startUnitId } from '../store/ids.js';
import { isSafeId } from '../store/local.js';
import { vaultRoot } from '../store/paths.js';
import { SOURCE_KINDS } from '../store/state.js';
import { heartbeatDue, loadUnit, recordHeartbeat, toolNamespace } from '../store/unit-store.js';
import { addedDependencies, asksUser, checkStart, editTimeWarnings, holderName, idText, unfinishedDependencies, } from '../team/check.js';
import { claimRelation, isStale, staleMinutesOf } from '../team/claims.js';
import { resolveActor } from '../team/identity.js';
import { hookParentPid, readSessionId, writeSessionId } from '../team/session.js';
import { pendingEvents } from '../team/sync.js';
import { loadTeamView } from '../team/view.js';
import { shouldAsk } from './ask.js';
import { resolveUnitRecord } from './resolve-unit.js';
import { soft } from './soft.js';
/** The longest reason an ask shows; each warning in it is capped already. */
const MAX_REASON = 2000;
/** The calls of the unit tool that take an acknowledge token (R62, R65). */
const TOKEN_CALLS = ['start', 'claim', 'advance', 'depend'];
/** The reason shown when a token call cannot be checked (R85): the person decides, never the agent alone. */
export const CANNOT_CHECK = 'harness: Confirm before continuing: the harness could not check this call.';
/**
 * The acting person and session, derived exactly as the MCP server derives them (HARNESS_SESSION_ID, else the session
 * file of the Claude Code process, else `pid-<that pid>`), so a hook never takes its own session for another one.
 * A payload session id is recorded in the session file first when the file is missing or differs (SessionStart did
 * not write it): the server then reads the same id on its next call. When the file cannot be written, both fall
 * back to the same pid.
 */
function hookActor(cwd, payload, env) {
    const ppid = hookParentPid(env);
    recordPayloadSession(env, ppid, payload.sessionId);
    return resolveActor(cwd, env, { ppid });
}
function recordPayloadSession(env, ppid, sessionId) {
    if (!sessionId || env.HARNESS_SESSION_ID?.trim())
        return;
    soft(undefined, () => {
        if (readSessionId(env, ppid) !== sessionId)
            writeSessionId(env, ppid, sessionId);
    });
}
/** The config and store a hook reads, or null when there is no store. */
function storeOf(cwd, deps) {
    const config = deps.config ?? loadConfig({ cwd, env: deps.env });
    const vault = deps.vault ?? vaultRoot(deps.env, config.config.team?.path);
    return fs.existsSync(path.join(vault, '.git')) ? { config, vault } : null;
}
/** The unit whose branch is checked out at `dir`, with who is acting; null when any part is missing. */
export function teamAt(dir, payload, deps) {
    return soft(null, () => {
        if (!currentBranch(dir))
            return null; // outside a repo or detached: no unit, and nothing more is read
        const store = storeOf(dir, deps);
        if (!store)
            return null;
        const actor = hookActor(dir, payload, deps.env);
        const unit = resolveUnitRecord(dir, store.vault, deps.env, store.config, actor);
        return unit ? { unit, actor, dir, ...store } : null;
    });
}
function toolContext(cwd, actor, config, vault, deps) {
    return { cwd, env: deps.env, config, vault, root: '', now: deps.now, actor, syncMode: deps.syncMode ?? 'background' };
}
/**
 * Record a heartbeat when the actor holds this unit in this session and was last active on it more than 15 min
 * ago (§7.4). Decided on the state already read, then again under the write lock, which is never waited for.
 * Never fails the hook.
 */
export function heartbeat(cwd, unit, actor, config, vault, deps) {
    if (!heartbeatDue(unit.state, actor, deps.now()))
        return;
    soft(false, () => recordHeartbeat(toolContext(cwd, actor, config, vault, deps), unit));
}
/** The text the person sees: the warnings that ask, then the question. */
function reason(lead, warnings, question) {
    const text = `harness: ${lead}${warnings.filter(asksUser).map((w) => w.message).join(' ')} ${question}`;
    return text.length > MAX_REASON ? `${text.slice(0, MAX_REASON - 1)}…` : text;
}
/** Ask before an edit or commit in a unit someone else (or your other active session) holds now (§7.5). */
export function claimAsk(t, on, deps) {
    const now = deps.now();
    const stale = staleMinutesOf(t.config.config);
    const { id, state, ns } = t.unit;
    const view = { units: new Map([[id, state]]), ns, files: new Map() }; // the one unit, nothing else
    const warnings = editTimeWarnings(id, t.actor, view, now, stale);
    const relation = claimRelation(state, t.actor, now, stale);
    if (!shouldAsk({ on, warnings, relation, carriesToken: false }))
        return null;
    return reason('', warnings, `Allow this ${on} anyway?`);
}
/** The deepest folder of `file` that exists (an edit may create the folders below it). */
function nearestDir(file) {
    let dir = path.dirname(file);
    for (;;) {
        if (fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory())
            return dir;
        const up = path.dirname(dir);
        if (up === dir)
            return null;
        dir = up;
    }
}
/** Edit, Write and MultiEdit: heartbeat, and ask when the file's unit is held by someone else now. */
export function preEdit(payload, deps) {
    return soft(null, () => {
        if (!payload.filePath)
            return null;
        const dir = nearestDir(path.resolve(payload.cwd, payload.filePath));
        const t = dir ? teamAt(dir, payload, deps) : null;
        if (!t)
            return null;
        heartbeat(t.dir, t.unit, t.actor, t.config, t.vault, deps);
        return claimAsk(t, 'edit', deps);
    });
}
/**
 * Shell words: quotes kept together (and removed), and `&&`, `||`, `;`, `|`, `&`, `(`, `)` and newlines as words of
 * their own.
 */
function shellWords(command) {
    const words = [];
    const re = /(&&|\|\||[;|&()\n])|[^\S\n]+|"([^"]*)"|'([^']*)'|([^\s;&|()"']+)/g;
    let word = null;
    for (let m = re.exec(command); m; m = re.exec(command)) {
        if (m[1] !== undefined) {
            if (word !== null)
                words.push(word);
            words.push(m[1]);
            word = null;
        }
        else if (m[0].trim() === '') {
            if (word !== null)
                words.push(word);
            word = null;
        }
        else {
            word = (word ?? '') + (m[2] ?? m[3] ?? m[4] ?? m[0]); // adjacent parts form one word: a"b c"
        }
    }
    if (word !== null)
        words.push(word);
    return words;
}
const SEPARATORS = new Set(['&&', '||', ';', '|', '&', '\n', '(', ')']);
/**
 * Words that run the command after them (shell keywords and wrappers), each with its options that take a value as
 * the next word: `sudo -u x git commit` is a git commit.
 */
const WRAPPERS = new Map([
    ['sudo', new Set(['-u', '-g', '-h', '-p', '-C', '-D', '-r', '-t', '-U', '-T'])],
    ['doas', new Set(['-u', '-C'])],
    ['env', new Set(['-u', '-C', '-S'])],
    ['nice', new Set(['-n'])],
    ['xargs', new Set(['-I', '-L', '-P', '-d', '-E', '-s', '-a', '-n'])],
    ['time', new Set(['-f', '-o'])],
    ['exec', new Set(['-a'])],
    ...['command', 'builtin', 'nohup', '!', '{', 'if', 'then', 'else', 'elif', 'do', 'while', 'until'].map((w) => [w, new Set()]),
]);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
/**
 * Where a simple command's own command word is: past `NAME=value` assignments, and past wrappers (with their options
 * and assignments), so `FOO=1 sudo -u x git commit` finds `git`.
 */
function commandWord(words) {
    let k = 0;
    for (;;) {
        while (k < words.length && ASSIGNMENT.test(words[k]))
            k++;
        const takesValue = k < words.length ? WRAPPERS.get(words[k]) : undefined;
        if (!takesValue)
            return k;
        k++;
        while (k < words.length && (words[k].startsWith('-') || ASSIGNMENT.test(words[k]))) {
            k += takesValue.has(words[k]) ? 2 : 1;
        }
    }
}
/** git, however it is named: `git` or a path ending in `/git`. */
const isGit = (word) => word === 'git' || (word !== undefined && word.endsWith('/git'));
/** git's own options that take a value as the next word. */
const GIT_VALUE_OPTIONS = new Set(['-c', '-C', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env']);
/**
 * Where a shell command's git commit runs, if it has one (m1, m6). Walks the simple commands in order: a `cd <dir>`
 * (inside a `( … )` subshell too) moves the directory; a `git [options] commit` is a commit when `commit` is git's
 * subcommand (not `commit-tree`, not an option's value), and that command's own `-C <dir>` moves it further.
 * `-c <value>` pairs are skipped. Leading `NAME=value` words and wrappers (`sudo`, `env`, `time`, `command`, `!`,
 * `then` and the like) are skipped, git is also found by path (`/usr/bin/git`), and `&` separates commands.
 * `dir` is where the commit runs, or where the last `cd` left the command. pushd, `env -C` and --git-dir are not
 * followed.
 */
export function commandTarget(command, cwd) {
    const words = shellWords(command);
    let dir = cwd;
    for (let i = 0; i < words.length;) {
        let end = i;
        while (end < words.length && !SEPARATORS.has(words[end]))
            end++;
        const simple = words.slice(i, end);
        const [head, ...args] = simple.slice(commandWord(simple));
        if (head === 'cd' && args[0] !== undefined)
            dir = path.resolve(dir, args[0]);
        if (isGit(head)) {
            let here = dir;
            let k = 0;
            while (k < args.length && args[k].startsWith('-')) {
                const opt = args[k];
                if (opt === '-C' && args[k + 1] !== undefined)
                    here = path.resolve(here, args[k + 1]);
                k += GIT_VALUE_OPTIONS.has(opt) ? 2 : 1;
            }
            if (args[k] === 'commit')
                return { dir: here, commit: true };
        }
        i = end + 1;
    }
    return { dir, commit: false };
}
/**
 * Bash: heartbeat for the unit where the command runs, and for `git commit`, ask as for an edit. `atCwd` is what the
 * other guards already read for the payload's cwd (its config, store and unit), reused when the command runs there.
 */
export function preBashTeam(payload, deps, atCwd) {
    return soft(null, () => {
        const { dir, commit } = commandTarget(payload.command ?? '', payload.cwd);
        const here = atCwd && path.resolve(dir) === path.resolve(payload.cwd);
        if (here && !atCwd.unit)
            return null; // no unit where the command runs: nothing more to read
        const t = here
            ? { unit: atCwd.unit, actor: hookActor(dir, payload, deps.env), config: atCwd.config, vault: atCwd.vault, dir }
            : teamAt(dir, payload, deps); // another checkout may have its own config
        if (!t)
            return null;
        heartbeat(t.dir, t.unit, t.actor, t.config, t.vault, deps);
        return commit ? claimAsk(t, 'commit', deps) : null;
    });
}
const str = (v) => (typeof v === 'string' ? v : undefined);
/** The unit a unit tool call is about, derived the way the engine does for start; null when it names none. */
function callUnitId(action, input) {
    if (action !== 'start')
        return str(input.id) ?? null;
    const source = SOURCE_KINDS.find((k) => k === input.source);
    if (!source)
        return null;
    const parts = { source, ref: str(input.ref), id: str(input.id), text: str(input.text) };
    return startUnitId(Object.fromEntries(Object.entries(parts).filter(([, v]) => v !== undefined)));
}
/** depend's check: the unfinished dependencies the call adds (R62). Nothing for input the tool would refuse. */
function dependWarnings(id, input, view, now, stale) {
    const on = input.on;
    if (!Array.isArray(on) || !on.every((d) => typeof d === 'string' && isSafeId(d)) || on.includes(id))
        return [];
    return unfinishedDependencies(id, addedDependencies(on, view.units.get(id)?.depends ?? []), view, now, stale);
}
/** A token call the hook cannot check: it asks rather than let the agent's own token through (R85). */
class CannotCheck extends Error {
}
/**
 * The checkout the unit tool works in: CLAUDE_PROJECT_DIR (hooks get it, and the plugin's server is started there),
 * else the payload's cwd (R85).
 */
function projectDir(payload, env) {
    return env.CLAUDE_PROJECT_DIR?.trim() || payload.cwd;
}
/**
 * The unit tool: heartbeat for the unit the call names, and for start, claim, advance and depend calls that carry an
 * acknowledge token, ask with the engine's own check and id derivation (R65). A call without a token reads one unit
 * at most and fails open (silent); one with a token reads the namespace, as the engine does, and fails closed: when
 * any part cannot be checked (no id, no repo, no store, no such unit, an error), it asks (R85).
 */
export function preUnit(payload, deps) {
    const input = payload.toolInput ?? {};
    const action = str(input.action) ?? '';
    const on = TOKEN_CALLS.find((a) => a === action);
    const cwd = projectDir(payload, deps.env);
    if (!on || !str(input.acknowledge)?.trim()) {
        soft(undefined, () => heartbeatForCall(cwd, callUnitId(action, input), payload, deps));
        return null;
    }
    try {
        return checkTokenCall(cwd, on, input, payload, deps);
    }
    catch {
        return CANNOT_CHECK;
    }
}
function heartbeatForCall(cwd, id, payload, deps) {
    if (!id || !isSafeId(id))
        return;
    const store = storeOf(cwd, deps);
    if (!store)
        return;
    const actor = hookActor(cwd, payload, deps.env);
    const nsCtx = { cwd, env: deps.env, config: store.config, actor, vault: store.vault };
    const unit = loadUnit(nsCtx, id, { materialize: false, ns: toolNamespace(nsCtx) });
    if (unit)
        heartbeat(cwd, unit, actor, store.config, store.vault, deps);
}
/** The engine's check for a token call, or CannotCheck. */
function checkTokenCall(cwd, on, input, payload, deps) {
    const id = callUnitId(on, input);
    if (!id || !isSafeId(id) || !gitRoot(cwd))
        throw new CannotCheck();
    const store = storeOf(cwd, deps);
    if (!store)
        throw new CannotCheck();
    const { config, vault } = store;
    const actor = hookActor(cwd, payload, deps.env);
    const nsCtx = { cwd, env: deps.env, config, actor, vault };
    const ns = toolNamespace(nsCtx);
    const now = deps.now();
    const stale = staleMinutesOf(config.config);
    const view = loadTeamView(nsCtx, { ns });
    const state = view.units.get(id);
    // Only start may name a unit that does not exist yet; anything unreadable is never checked.
    if ((!state && on !== 'start') || view.unreadable?.has(id))
        throw new CannotCheck();
    if (state)
        heartbeat(cwd, { id, ns, state }, actor, config, vault, deps);
    const warnings = on === 'depend' ? dependWarnings(id, input, view, now, stale) : checkStart(id, actor, view, now, stale);
    const relation = state ? claimRelation(state, actor, now, stale) : 'none';
    if (!shouldAsk({ on, warnings, relation, carriesToken: true }))
        return null;
    return reason(`the agent wants to go on with unit ${on} for ${idText(id)} despite these warnings: `, warnings, 'Allow it only if you agreed to go ahead.');
}
/** The Stop line's holder part: you, your other session, the holder's name, a stale claim (as the board says), or unclaimed. */
function holderPart(state, actor, now, staleMinutes) {
    const claim = state.claim;
    if (!claim)
        return 'unclaimed';
    const you = actor !== null && claim.email === actor.email;
    if (isStale(state, now, staleMinutes))
        return `stale claim by ${you ? 'you' : holderName(claim)}`;
    if (you)
        return claim.agent === actor.agent ? 'held by you' : 'held by you in another session';
    return `held by ${holderName(claim)}`;
}
/** What the Stop line adds after the status: who holds the unit, and this unit's events not synced yet. */
export function stopTeamParts(cwd, payload, unit, store, deps) {
    const actor = soft(null, () => hookActor(cwd, payload, deps.env));
    const unsynced = soft(0, () => pendingEvents(store.vault, path.posix.join(unit.ns, 'units', unit.id)));
    const holder = holderPart(unit.state, actor, deps.now(), staleMinutesOf(store.config.config));
    return [holder, ...(unsynced > 0 ? [`${unsynced} unsynced`] : [])];
}
