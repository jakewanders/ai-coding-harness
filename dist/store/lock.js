import fs from 'node:fs';
export class LockTimeoutError extends Error {
    file;
    holderPid;
    constructor(file, holderPid) {
        super(`Timed out waiting for lock ${file} (held by pid ${holderPid ?? 'unknown'}). ` +
            'If no harness process is running, delete the lock file.');
        this.file = file;
        this.holderPid = holderPid;
        this.name = 'LockTimeoutError';
    }
}
const STEP_MS = 25;
function sleep(ms) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
function pidAlive(pid) {
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (e) {
        // EPERM means the process exists but belongs to someone else.
        return e.code === 'EPERM';
    }
}
function readLock(file) {
    try {
        const raw = fs.readFileSync(file, 'utf8');
        const mtimeMs = fs.statSync(file).mtimeMs;
        try {
            const j = JSON.parse(raw);
            if (typeof j.pid === 'number' && typeof j.at === 'number') {
                return { raw, info: { pid: j.pid, at: j.at }, mtimeMs };
            }
        }
        catch {
            // fall through: unparseable
        }
        return { raw, info: null, mtimeMs };
    }
    catch {
        return null;
    }
}
function isStale(held, staleMs) {
    const now = Date.now();
    if (held.info)
        return now - held.info.at > staleMs || !pidAlive(held.info.pid);
    // A crash mid-write can leave an empty or partial file; judge it by age.
    return now - held.mtimeMs > staleMs;
}
/**
 * Run fn while holding an exclusive lock file. Synchronous and cross-process.
 * Stale locks (older than staleMs, or held by a dead pid) are broken.
 */
export function withLock(file, fn, opts = {}) {
    const staleMs = opts.staleMs ?? 60_000;
    const waitMs = opts.waitMs ?? 10_000;
    const deadline = Date.now() + waitMs;
    const mine = JSON.stringify({ pid: process.pid, at: Date.now() });
    for (;;) {
        try {
            const fd = fs.openSync(file, 'wx');
            try {
                fs.writeSync(fd, mine);
            }
            finally {
                fs.closeSync(fd);
            }
            break;
        }
        catch (e) {
            if (e.code !== 'EEXIST')
                throw e;
        }
        const held = readLock(file);
        if (held && isStale(held, staleMs)) {
            // Re-check the contents so we do not delete a lock someone else just took.
            if (readLock(file)?.raw === held.raw) {
                try {
                    fs.unlinkSync(file);
                }
                catch {
                    // another waiter broke it first
                }
            }
            continue;
        }
        if (Date.now() >= deadline)
            throw new LockTimeoutError(file, held?.info?.pid ?? null);
        sleep(STEP_MS);
    }
    try {
        return fn();
    }
    finally {
        // Release only if the file is still ours (it may have been broken as stale).
        if (readLock(file)?.raw === mine) {
            try {
                fs.unlinkSync(file);
            }
            catch {
                // already gone
            }
        }
    }
}
