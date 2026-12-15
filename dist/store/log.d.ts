import { type HarnessEvent } from './events.js';
/** Create the store directory, init git (branch main) when needed, and commit harness-team.yaml if absent. */
export declare function ensureStore(root: string): void;
/** `<root>/<ns>/units/<unit>/events` */
export declare function eventsDir(root: string, ns: string, unit: string): string;
/** `<root>/<ns>/ledger/<entry>/events` */
export declare function ledgerEventsDir(root: string, ns: string, entry: string): string;
/** Commits a batch while the write lock is held. */
export type Append = (events: HarnessEvent[], docs?: Array<{
    rel: string;
    content: string;
}>, message?: string) => void;
/**
 * Run `fn` holding the store write lock. What `fn` reads from the store is still true when it calls `append`, so
 * any decision a commit depends on (who holds a claim, whether a unit exists) belongs inside `fn`. Not reentrant.
 */
export declare function withWriteLock<T>(root: string, fn: (append: Append) => T): T;
/**
 * Write events (and shared docs) and commit them as one commit authored by the
 * first event's actor. Serialized across processes by the store write lock.
 */
export declare function appendEvents(root: string, events: HarnessEvent[], docs?: Array<{
    rel: string;
    content: string;
}>, message?: string): void;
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
/** The current commit of the store, or null when there are none. */
export declare function storeHead(root: string): string | null;
export {};
