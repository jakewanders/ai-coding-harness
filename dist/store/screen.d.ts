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
/** Screen items for every string leaf of an event's data, so key words and tokens only pair within one value. */
export declare function dataItems(where: string, data: unknown): ScreenItem[];
