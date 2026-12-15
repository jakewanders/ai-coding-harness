/** One fetch per machine per this long. */
export declare const FETCH_THROTTLE_MS = 15000;
/** Every network git call is killed after this long. */
export declare const NET_TIMEOUT_MS = 10000;
/** A rejected push is rebased and retried this many times. */
export declare const PUSH_RETRIES = 3;
/** The push lock is stale only well past the longest legal pass (a dead holder is broken at once). */
export declare const PUSH_LOCK_STALE_MS: number;
export declare const pushLockFile: (root: string) => string;
export declare const dirtyFile: (root: string) => string;
export declare const fetchStampFile: (root: string) => string;
export interface FetchResult {
    fetched: boolean;
    ok: boolean;
    detail: string;
}
export interface PushResult {
    ok: boolean;
    pushed: boolean;
    detail: string;
}
/** A detail safe to show: no credentials in urls, no control characters, one line, capped. */
export declare function scrubDetail(text: string): string;
/**
 * Fetch the team remote and bring its new commits in, at most once per throttle window per machine. The attempt
 * is stamped before the fetch, success or not, so an offline machine pays one timeout per window at most.
 */
export declare function fetchThrottled(root: string, opts?: {
    force?: boolean;
    throttleMs?: number;
    now?: () => Date;
    timeoutMs?: number;
}): FetchResult;
/** How many local commits have not reached the team remote yet; 0 for a solo store (or no store). */
export declare function pendingCount(root: string): number;
/**
 * Push local commits to the team remote. A reject fetches, rebases (holding the write lock for that step only)
 * and retries. Never forces. Waits for a push already running on this machine instead of failing at once.
 */
export declare function pushWithRetry(root: string, opts?: {
    retries?: number;
    timeoutMs?: number;
}): PushResult;
/**
 * Ask for a background push after a local commit. The dirty flag is set first, then the push lock is tested: a
 * running sync either sees the flag before it finishes or re-checks it after releasing the lock, so no request is
 * lost. With no sync running, a detached `team sync --quiet` is started.
 */
export declare function kickBackgroundSync(root: string, cliPath: string): void;
/**
 * The background sync: fetch (throttled), then, holding the push lock, push while the dirty flag is set, clearing
 * it before each push. After releasing the lock the flag is checked again, so a request made during the last push
 * is not lost. Exits at once when another sync holds the push lock: that one sees the flag.
 */
export declare function runSyncLoop(root: string): {
    ok: boolean;
    detail: string;
};
