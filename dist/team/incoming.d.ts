export type Verdict = {
    ok: true;
    commits: number;
} | {
    ok: false;
    detail: string;
};
/** Untrusted text from a teammate's commit, made safe to show: no control or format characters, capped. */
export declare function safeShow(text: string): string;
/** Where a layout path belongs: its namespace and its stream folder (`<ns>/units/<id>` or `<ns>/ledger/<id>`). */
export interface LayoutPlace {
    ns: string;
    stream: string;
}
/**
 * Where `file` sits in the layout, or null when no writer makes such a path (R79). Matched from the right on the
 * exact tails writers produce, never by the first `units`, `ledger` or `docs` segment, so a namespace derived from
 * a remote may hold any of those words:
 * - `<ns>/units/<id>/events/<f>.json` and `<ns>/ledger/<id>/events/<f>.json`
 * - `<ns>/units/<id>/docs/<name>/<f>`, with `<name>` a shared doc (`reviews/cycle-<n>.json` included)
 * The namespace passes the namespace rule with at least two segments; the id passes the id rule.
 */
export declare function classifyPath(file: string): LayoutPlace | null;
/** Whether `file` is a path the engine writes (see classifyPath). */
export declare function isLayoutPath(file: string): boolean;
/**
 * Check every commit in `base..up` (every commit of `up` when base is null). Accepted: commits with one parent
 * (or a root commit), whose changes are all files added with mode 100644 at layout paths that are not already in
 * the store, whose folders and names never differ only in letter case from ones the store has. `harness-team.yaml` may only be added to a
 * store that has none. Anything else refuses the whole range, naming the first bad commit and its author.
 */
export declare function validateIncoming(root: string, base: string | null, up: string): Verdict;
