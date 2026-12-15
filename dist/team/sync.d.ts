/** One fetch per machine per this long. */
export declare const FETCH_THROTTLE_MS = 15000;
/** Every network git call is killed after this long. */
export declare const NET_TIMEOUT_MS = 10000;
/** A rejected push is rebased and retried this many times. */
export declare const PUSH_RETRIES = 3;
/** The board's merge waits this long at most for the write lock, on its event loop; then it merges on the next pull. */
export declare const BOARD_LOCK_WAIT_MS = 250;
/** The push lock is stale only well past the longest legal pass (a dead holder is broken at once). */
export declare const PUSH_LOCK_STALE_MS: number;
export declare const pushLockFile: (root: string) => string;
export declare const dirtyFile: (root: string) => string;
export declare const fetchStampFile: (root: string) => string;
/** When this machine last fetched and integrated the team remote successfully (the board's "synced"). */
export declare const pullStampFile: (root: string) => string;
export interface FetchResult {
    fetched: boolean;
    ok: boolean;
    detail: string;
    /** fetchNow only: fetched, but the write lock was busy, so the merge waits for the next pull (not an error). */
    deferred?: boolean;
}
export interface PushResult {
    ok: boolean;
    pushed: boolean;
    detail: string;
}
/**
 * A detail safe to show: no credentials in urls (userinfo, with or without a scheme, and credential-named query,
 * fragment or matrix parameters), no control characters, one line, capped.
 */
export declare function scrubDetail(text: string): string;
export interface NetResult {
    ok: boolean;
    stdout: string;
    stderr: string;
    timedOut: boolean;
}
/**
 * Run a network git command with a hard timeout and no prompt. Output goes to files, not pipes, and git runs in
 * its own process group, so a hung transport (or a grandchild holding the output open) is killed with it instead
 * of keeping the caller waiting.
 */
export declare function netGit(root: string, args: string[], timeoutMs: number): NetResult;
/** When this machine last tried a fetch of the team remote (ms since the epoch), or null. Reads one small file. */
export declare function lastFetchAt(root: string): number | null;
/** When this machine last fetched and integrated the team remote successfully (ms since the epoch), or null. */
export declare function lastPullAt(root: string): number | null;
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
/**
 * netGit without blocking the caller's event loop: git runs in its own process group, and on the timeout, an
 * abort or its own exit the whole group is killed, so a hung transport (or a grandchild holding the output open)
 * never outlives the call.
 */
export declare function netGitAsync(root: string, args: string[], timeoutMs: number, signal?: AbortSignal): Promise<NetResult>;
/**
 * fetchThrottled({ force: true }) for a caller whose event loop must stay free (the board server): the fetch runs
 * in a git child process, awaited; only the local integration (under the write lock, never across a network call)
 * runs in this process, and it waits for that lock briefly (BOARD_LOCK_WAIT_MS): when the lock stays busy the result
 * is `deferred` and the next pull merges. Stamps the attempt like fetchThrottled.
 */
export declare function fetchNow(root: string, opts?: {
    timeoutMs?: number;
    signal?: AbortSignal;
    now?: () => Date;
    lockWaitMs?: number;
}): Promise<FetchResult>;
/** How many local commits have not reached the team remote yet; 0 for a solo store (or no store). */
export declare function pendingCount(root: string): number;
/**
 * The units (`<ns>/units/<id>`) that pendingCount's commits touch: those with an event file added in a local commit
 * the team remote does not have yet. One `git log` over the same range. Empty for a solo store (or no store).
 */
export declare function pendingUnits(root: string): Set<string>;
/**
 * How many event files under the store folder `rel` (a unit, `<ns>/units/<id>`) the team remote does not have yet:
 * the ones added on this branch since the last upstream it accepted, or all of them before the first push. Local
 * git only; 0 for a solo store (or no store).
 */
export declare function pendingEvents(root: string, rel: string): number;
/**
 * Why sync is stuck, read from the store's refs with local git only (no network), or null. Sync keeps a refused
 * upstream in its incoming ref and never moves the accepted one, so a refusal stays visible here until it is fixed:
 * - the upstream was rewritten (R75): the accepted upstream is not in what was fetched;
 * - the fetched range was refused (R73): it is not in the local branch and the incoming check says no.
 * A range that is merely not applied yet (another process between its fetch and its integration) is not stuck, nor
 * is an incoming ref at or behind the accepted one: a push moves the accepted ref, and only the next fetch can say
 * more. A rewind to an older commit is still refused by the fetch that brings it in (integrate).
 */
export declare function syncRefusal(root: string): string | null;
/**
 * Whether the store file at `rel` is on the team remote, as far as this machine knows: the last upstream it
 * accepted has it. Local only (no network); false for a solo store or before the first push.
 */
export declare function onRemote(root: string, rel: string): boolean;
/**
 * Whether push output says another push got there first, so fetch, check, rebase and retry: a plain `[rejected]`
 * (fetch first, non-fast-forward), or a `[remote rejected]` whose reason is a ref-update race (two pushes passed the
 * remote's checks at once). Any other `[remote rejected]` (a hook, a protected branch) is the remote saying no,
 * reported at once (R78).
 */
export declare function isPushRace(output: string): boolean;
/**
 * Push local commits to the team remote. A reject fetches, rebases (holding the write lock for that step only)
 * and retries. Never forces. Waits a bounded time for a push already running on this machine; past that it
 * reports the commits pending (ok, not pushed): the running one pushes them (R77).
 */
export declare function pushWithRetry(root: string, opts?: {
    retries?: number;
    timeoutMs?: number;
    lockWaitMs?: number;
}): PushResult;
/**
 * Ask for a background push after a local commit. The dirty flag is set first, then the push lock is tested: a
 * running sync either sees the flag before it finishes or re-checks it after releasing the lock, so no request is
 * lost. With no sync running, a detached `team sync --quiet` is started.
 */
export declare function kickBackgroundSync(root: string, cliPath: string): void;
/**
 * Start a detached `team sync --quiet` for the store and return at once. Spawns no git: callers that must not
 * block (the server's timer) check what they need from files first.
 */
export declare function startSyncProcess(root: string, cliPath: string): void;
/**
 * The background sync: fetch (throttled), then, holding the push lock, push while the dirty flag is set, clearing
 * it before each push and refreshing the lock's stamp. One hold makes at most PUSHES_PER_HOLD pushes; after each
 * release the flag is checked again and the loop takes the lock anew, so a request made during the last push is
 * not lost and a waiting foreground push gets its turn (R77). Exits at once when another sync holds the push lock:
 * that one sees the flag.
 */
export declare function runSyncLoop(root: string): {
    ok: boolean;
    detail: string;
};
