export type Verdict = {
    ok: true;
    commits: number;
} | {
    ok: false;
    detail: string;
};
/** Untrusted text from a teammate's commit, made safe to show: no control or format characters, capped. */
export declare function safeShow(text: string): string;
/**
 * Whether `file` is a path the engine writes: an event or doc version of a unit, or a ledger event, under a
 * namespace the store accepts. A namespace may itself hold a `units` or `ledger` segment, so splits are tried left
 * to right; the first that lands in an `events` or `docs` folder decides.
 */
export declare function isLayoutPath(file: string): boolean;
/**
 * Check every commit in `base..up` (every commit of `up` when base is null). Accepted: commits with one parent
 * (or a root commit), whose changes are all files added with mode 100644 at layout paths that are not already in
 * the store, whose folders and names never differ only in letter case from ones the store has. `harness-team.yaml` may only be added to a
 * store that has none. Anything else refuses the whole range, naming the first bad commit and its author.
 */
export declare function validateIncoming(root: string, base: string | null, up: string): Verdict;
