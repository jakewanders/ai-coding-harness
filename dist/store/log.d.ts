import { type HarnessEvent } from './events.js';
export declare const TEAM_FILE = "harness-team.yaml";
/** The store's write lock file. */
export declare const writeLockFile: (root: string) => string;
/**
 * Create the store directory, init git (branch main) when needed, and commit harness-team.yaml if absent. A git
 * repository that already has commits but no harness-team.yaml is someone's project, not a store: refused,
 * untouched (R76).
 */
export declare function ensureStore(root: string): void;
/**
 * The top of the git work tree `root` would be created inside, or null. A new store is never made inside one (a
 * project, or another store): a mis-set vault is refused instead of growing a nested repository (R76). A folder that
 * work tree ignores (a dotfiles repo at home ignoring `.harness/`) is not part of it, so it is allowed.
 */
export declare function enclosingWorkTree(root: string): string | null;
/** `<root>/<ns>/units/<unit>/events` */
export declare function eventsDir(root: string, ns: string, unit: string): string;
/** `<root>/<ns>/ledger/<entry>/events` */
export declare function ledgerEventsDir(root: string, ns: string, entry: string): string;
/**
 * The namespace whose `units/` or `ledger/` folder `ns` would sit inside, when that folder holds streams in the
 * store: `<a>/units/<b>/...` under an `<a>/units` with a unit in it. Writing there would put files inside another
 * repo's streams. Checked for typed namespaces only (R74): a namespace derived from a remote is never refused, and
 * the exact-depth readers keep both streams apart.
 */
export declare function enclosingNamespace(root: string, ns: string): {
    ns: string;
    folder: string;
} | null;
/** Commits a batch while the write lock is held. */
export type Append = (events: HarnessEvent[], docs?: Array<{
    rel: string;
    content: string;
}>, message?: string) => void;
/**
 * Run `fn` holding the store write lock. What `fn` reads from the store is still true when it calls `append`, so
 * any decision a commit depends on (who holds a claim, whether a unit exists) belongs inside `fn`. Not reentrant.
 * A rebase left behind by a killed sync is undone first, so nothing is ever committed on a detached HEAD.
 * `waitMs` bounds the wait for a busy lock (default 10 s); past it, this throws and nothing is written.
 */
export declare function withWriteLock<T>(root: string, fn: (append: Append) => T, opts?: {
    waitMs?: number;
}): T;
type ReadResult = {
    events: HarnessEvent[];
    skipped: Array<{
        file: string;
        reason: string;
    }>;
};
/**
 * Read events under `dir` (absolute, or relative to root) in git history order
 * (topological, oldest first); within a commit, by id. Content comes from the
 * commit that added each file, so working-tree edits and uncommitted files are
 * ignored. Invalid files go to `skipped`. Throws if git log fails.
 */
export declare function readEvents(root: string, dir: string): ReadResult;
/**
 * Read every unit's events under one namespace with a single `git log` and a
 * single `git cat-file`, however many units there are. Each unit's result is
 * exactly what readEvents returns for its events directory. Units with no
 * event files are absent from the map.
 */
export declare function readNamespaceEvents(root: string, ns: string): Map<string, ReadResult>;
/**
 * Every ledger event of one namespace, `<ns>/ledger/<id>/events/<file>.json` and nothing at another depth, in git
 * history order, with a single `git log` and a single `git cat-file`.
 */
export declare function readLedgerEvents(root: string, ns: string): ReadResult;
/**
 * Every path committed at the store's tip (see storeHead), decoded like a committed path; none when it has no
 * commits yet. Read from the commit, not the index, which a rebase in progress rewrites.
 */
export declare function trackedFiles(root: string): string[];
/**
 * The current commit of the store's branch, or null when there are none. While a rebase runs HEAD is detached on
 * half-rebased history; the branch still holds every local commit, so this (and every reader) reads the branch.
 */
export declare function storeHead(root: string): string | null;
export {};
