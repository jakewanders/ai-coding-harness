/** One outgoing text: `where` names it in findings; `kind` picks the rules that apply. */
export interface ScreenItem {
    where: string;
    text: string;
    kind: 'data' | 'doc';
}
export type ScreenResult = {
    ok: true;
} | {
    ok: false;
    findings: string[];
};
/** Raised by record/createUnit when outgoing content fails the screen. Nothing is written. */
export declare class ScreenError extends Error {
    readonly findings: string[];
    constructor(findings: string[]);
}
/**
 * Screen text bound for the team store (§7.8). Credentials block everywhere;
 * email addresses block in event data only. Findings name the item and the
 * rule, never the matched text. The event actor is not screened.
 */
export declare function screenOutgoing(items: ScreenItem[]): ScreenResult;
/**
 * Screen items for an event's data: every string leaf (and object key) on its
 * own, so key words and tokens in unrelated fields don't pair up; plus each
 * value joined to its parent key (`token: <value>`) and to any credential-named
 * sibling value (the `{field: 'api_key', value: ...}` pattern), so a secret
 * stored under a key-word name is still caught.
 */
export declare function dataItems(where: string, data: unknown): ScreenItem[];
