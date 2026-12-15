import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULTS } from '../config/defaults.js';
import { lockHeld } from '../store/lock.js';
import { FETCH_THROTTLE_MS, PUSH_LOCK_STALE_MS, fetchThrottled, kickBackgroundSync, lastFetchAt, pushLockFile, pushWithRetry, runSyncLoop, startSyncProcess, } from './sync.js';
const modeOf = (ctx) => ctx.syncMode ?? 'background';
/** The `team sync` entry point next to this build: dist/cli.js when running from dist. */
export function syncCliPath() {
    return fileURLToPath(new URL('../cli.js', import.meta.url));
}
/**
 * Whether the store has a team remote. Reads `.git/config` and spawns nothing, so a solo store pays one file read
 * per write and the server's timer never blocks on git. Sync itself still checks the store properly.
 */
export function hasOrigin(root) {
    try {
        return /^\s*\[remote\s+"origin"\]/m.test(fs.readFileSync(path.join(root, '.git', 'config'), 'utf8'));
    }
    catch {
        return false;
    }
}
/**
 * After a local commit: ask for a push. Background starts (or wakes) the detached sync and returns at once. Any
 * failure is swallowed: the commit is safe locally, counted as pending, and the next write, hook or timer retries.
 */
export function syncAfterWrite(ctx) {
    const mode = modeOf(ctx);
    if (mode === 'off' || !hasOrigin(ctx.vault))
        return;
    try {
        if (mode === 'inline') {
            runSyncLoop(ctx.vault);
            return;
        }
        const cli = syncCliPath();
        if (fs.existsSync(cli))
            kickBackgroundSync(ctx.vault, cli);
    }
    catch {
        // as above
    }
}
/**
 * Fetch before a decision that needs fresh data: forced for start and claim, throttled for advance and check. A
 * failed fetch is not an error: the decision is made on the local clone, and a claim made then stays tentative
 * until its push lands. Null when nothing was tried (solo, or sync off).
 */
export function fetchBefore(ctx, force = false) {
    if (modeOf(ctx) === 'off' || !hasOrigin(ctx.vault))
        return null;
    try {
        return fetchThrottled(ctx.vault, { force });
    }
    catch {
        return null;
    }
}
/** Push a claim in the foreground and say whether others can see it now (§7.3 step 4, §7.4). */
export function pushClaim(ctx) {
    const team = Boolean(ctx.config.config.team?.remote);
    const solo = () => team
        ? { state: 'not_joined', tentative: true, detail: 'a team remote is configured, but this machine has not joined the team store' }
        : { state: 'solo', tentative: false, detail: 'solo' };
    if (!hasOrigin(ctx.vault))
        return solo();
    if (modeOf(ctx) === 'off')
        return { state: 'off', tentative: true, detail: 'sync is off' };
    const p = pushWithRetry(ctx.vault);
    if (p.ok && p.detail === 'solo')
        return solo();
    // `up to date`: nothing of ours is missing from the remote, so a push already running took it there.
    if (p.ok && (p.pushed || p.detail === 'up to date'))
        return { state: 'confirmed', tentative: false, detail: p.detail };
    // ok but not pushed is a push still running on this machine: the claim is not visible yet (Task 14 R77).
    return { state: p.ok ? 'pending' : 'offline', tentative: true, detail: p.detail };
}
/** The user-facing line for a tentative claim; none for a confirmed or solo one. */
export function tentativeLines(sync) {
    if (!sync.tentative)
        return [];
    if (sync.state === 'not_joined') {
        return ["Claimed offline. The team store is not joined on this machine, so others can't see this claim until it is."];
    }
    return ["Claimed offline. Others can't see this claim until it syncs."];
}
/** The server's poll interval: `team.poll_seconds`, else the built-in default. */
export function pollMs(config) {
    return (config.team?.poll_seconds ?? DEFAULTS.team.poll_seconds) * 1000;
}
/**
 * One tick of the server's periodic sync. Reads two files and at most starts a detached `team sync`: no git runs in
 * the server process, so its event loop never waits on the network. The started run fetches (throttled) and pushes
 * whatever is pending, even after an offline failure cleared the dirty flag, because a run is itself a request.
 * Skipped while a push runs on this machine, or while a fetch was tried within the throttle window (that run, or
 * the next tick, covers it).
 */
export function periodicTick(root, cliPath, now = new Date()) {
    if (!hasOrigin(root))
        return 'solo';
    if (lockHeld(pushLockFile(root), PUSH_LOCK_STALE_MS))
        return 'busy';
    const last = lastFetchAt(root);
    const age = last === null ? Infinity : now.getTime() - last;
    if (age >= 0 && age < FETCH_THROTTLE_MS)
        return 'throttled';
    startSyncProcess(root, cliPath);
    return 'started';
}
/** Start the server's periodic sync. The timer never keeps the process alive. */
export function startPeriodicSync(ctx) {
    const cli = syncCliPath();
    const timer = setInterval(() => {
        try {
            if (fs.existsSync(cli))
                periodicTick(ctx.vault, cli);
        }
        catch {
            // the next tick tries again
        }
    }, pollMs(ctx.config.config));
    timer.unref();
    return timer;
}
