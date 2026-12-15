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
const GUARD_STALE_MS = 5_000;
/**
 * Run fn holding the short guard lock `file + '.break'`. Every compare-and-unlink
 * on the main lock file happens under it, so check and act cannot interleave.
 * Returns false (without running fn) if the guard stays busy until deadline.
 */
function underGuard(file, deadline, fn) {
    const guard = file + '.break';
    for (;;) {
        try {
            fs.closeSync(fs.openSync(guard, 'wx'));
            break;
        }
        catch (e) {
            if (e.code !== 'EEXIST')
                throw e;
        }
        try {
            if (Date.now() - fs.statSync(guard).mtimeMs > GUARD_STALE_MS) {
                fs.unlinkSync(guard);
                continue;
            }
        }
        catch {
            continue; // guard vanished; retry
        }
        if (Date.now() >= deadline)
            return false;
        sleep(5);
    }
    try {
        fn();
    }
    finally {
        try {
            fs.unlinkSync(guard);
        }
        catch {
            // already gone
        }
    }
    return true;
}
/**
 * Run fn while holding an exclusive lock file. Synchronous and cross-process; not reentrant.
 * Stale locks (older than staleMs, or held by a dead pid) are broken.
 */
export function withLock(file, fn, opts = {}) {
    const staleMs = opts.staleMs ?? 60_000;
    const waitMs = opts.waitMs ?? 10_000;
    const deadline = Date.now() + waitMs;
    let mine = '';
    for (;;) {
        // Stamp right before creating, so a long wait does not make the new lock look old.
        mine = JSON.stringify({ pid: process.pid, at: Date.now() });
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
            underGuard(file, deadline, () => {
                const again = readLock(file);
                if (again && again.raw === held.raw && isStale(again, staleMs)) {
                    try {
                        fs.unlinkSync(file);
                    }
                    catch {
                        // already gone
                    }
                }
            });
            continue;
        }
        if (Date.now() >= deadline)
            throw new LockTimeoutError(file, held?.info?.pid ?? null);
        sleep(STEP_MS);
    }
    /** Stamp the held lock with the current time, so a long but live holder never looks stale. */
    const refresh = () => {
        underGuard(file, Date.now() + 5_000, () => {
            if (readLock(file)?.raw !== mine)
                return; // not ours any more
            const next = JSON.stringify({ pid: process.pid, at: Date.now() });
            const tmp = `${file}.${process.pid}.tmp`;
            try {
                fs.writeFileSync(tmp, next);
                fs.renameSync(tmp, file);
                mine = next;
            }
            catch {
                fs.rmSync(tmp, { force: true });
            }
        });
    };
    try {
        return fn(refresh);
    }
    finally {
        // Release only if the file is still exactly ours, checked under the guard.
        underGuard(file, Date.now() + 5_000, () => {
            if (readLock(file)?.raw === mine) {
                try {
                    fs.unlinkSync(file);
                }
                catch {
                    // already gone
                }
            }
        });
    }
}
/** Whether `file` is held right now: present, and neither older than staleMs nor held by a dead process. */
export function lockHeld(file, staleMs = 60_000) {
    const held = readLock(file);
    return held !== null && !isStale(held, staleMs);
}
