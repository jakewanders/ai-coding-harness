export declare class LockTimeoutError extends Error {
    readonly file: string;
    readonly holderPid: number | null;
    constructor(file: string, holderPid: number | null);
}
/**
 * Run fn while holding an exclusive lock file. Synchronous and cross-process; not reentrant.
 * Stale locks (older than staleMs, or held by a dead pid) are broken.
 */
export declare function withLock<T>(file: string, fn: (refresh: () => void) => T, opts?: {
    staleMs?: number;
    waitMs?: number;
}): T;
/** Whether `file` is held right now: present, and neither older than staleMs nor held by a dead process. */
export declare function lockHeld(file: string, staleMs?: number): boolean;
