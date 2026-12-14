import { type HarnessEvent } from './events.js';
/** Create the store directory, init git (branch main) when needed, and commit harness-team.yaml if absent. */
export declare function ensureStore(root: string): void;
/** `<root>/<ns>/units/<unit>/events` */
export declare function eventsDir(root: string, ns: string, unit: string): string;
/** `<root>/<ns>/ledger/<entry>/events` */
export declare function ledgerEventsDir(root: string, ns: string, entry: string): string;
/**
 * Write events (and shared docs) and commit them as one commit authored by the
 * first event's actor. Serialized across processes by the store write lock.
 */
export declare function appendEvents(root: string, events: HarnessEvent[], docs?: Array<{
    rel: string;
    content: string;
}>, message?: string): void;
/**
 * Read events under `dir` (absolute, or relative to root) in commit order; within a
 * commit, by id. Uncommitted files are not returned. Invalid files go to `skipped`.
 */
export declare function readEvents(root: string, dir: string): {
    events: HarnessEvent[];
    skipped: Array<{
        file: string;
        reason: string;
    }>;
};
/** The current commit of the store, or null when there are none. */
export declare function storeHead(root: string): string | null;
