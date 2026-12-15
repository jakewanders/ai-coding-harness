import type { UnitState } from './state.js';
export { workdirFor, readLocal, writeLocal } from './local.js';
export declare const SHARED_DOCS: readonly string[];
export declare function isSharedDoc(name: string): boolean;
/**
 * Copy the latest version of each shared doc into the workdir, never
 * overwriting a local edit that has not been captured. Also writes history.md.
 */
export declare function materialize(storeRoot: string, workdir: string, state: UnitState): {
    written: string[];
    keptLocal: string[];
    rejected: string[];
};
/** Shared docs in the workdir whose content differs from what was last materialized or captured. */
export declare function captureDocs(_storeRoot: string, workdir: string, _state: UnitState): Array<{
    name: string;
    content: string;
}>;
/** Record that these docs were committed, so captureDocs stops returning them. */
export declare function markCaptured(workdir: string, docs: Array<{
    name: string;
    content: string;
}>): void;
/**
 * Of the changed `docs`, the ones that must not be captured (R41): the store's current version is neither the one
 * the change started from nor the same content. Without a known base any different stored version counts. A doc
 * the store has no version of is never stale.
 */
export declare function staleDocs(storeRoot: string, workdir: string, state: UnitState, docs: Array<{
    name: string;
    content: string;
}>): string[];
/**
 * Read-only: the store's current version of shared doc `name` for a unit, as
 * pinned by its doc.written events, or null when there is none or the pinned
 * file is missing, a symlink out of the store, or not a regular file. Writes nothing.
 */
export declare function readSharedDoc(storeRoot: string, state: UnitState, name: string): string | null;
