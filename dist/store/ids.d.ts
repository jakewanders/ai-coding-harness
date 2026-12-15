import type { SourceKind } from './state.js';
/** The pull number a ref names. A query or fragment never does: it can hold a comment's id or a line. */
export declare function pullNumber(ref: string): string | undefined;
/** `local-` plus the first 8 hex of sha256 over the source text; stable for equal text. */
export declare function syntheticId(sourceText: string): string;
/**
 * The id `unit start` gives a unit: the explicit id, else the ticket key, `pr-<number>`, or a synthetic id. For a
 * pr the synthetic id comes from the ref whenever there is one (two pulls can share a title), and from the text
 * only without a ref; for any other source from the text, else the ref. Null when there is nothing to derive one
 * from: no id, and for a ticket no ref, for anything else neither text nor ref (blank counts as none). Anything
 * predicting start must use this.
 */
export declare function startUnitId(input: {
    source: SourceKind;
    ref?: string;
    id?: string;
    text?: string;
}): string | null;
/**
 * Unit id embedded in a branch name: the first tracker-form token, else a
 * known id that appears as a whole segment of the branch, else null.
 */
export declare function unitFromBranch(branch: string, knownIds?: string[]): string | null;
/** Lowercase ASCII slug: letters, digits and single dashes. */
export declare function slugify(title: string): string;
export declare const BRANCH_MAX = 60;
/** `<id>-<slug>` trimmed to 60 chars, never ending in a dash. */
export declare function branchNameFor(id: string, title: string): string;
