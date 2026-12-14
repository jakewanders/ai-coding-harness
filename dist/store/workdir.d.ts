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
