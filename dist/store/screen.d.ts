/** One outgoing text: `where` names it in findings; `kind` picks the rules that apply. */
export interface ScreenItem {
    where: string;
    text: string;
    kind: 'data' | 'doc';
    /** A structural finding made while flattening event data (rules A-D); reported as-is. */
    finding?: string;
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
/** Replace every email-shaped substring with `<email>`. */
export declare function redactEmails(text: string): string;
/**
 * R18: email addresses in event data are redacted to `<email>` (every string
 * leaf and object key), not refused. Returns new drafts; the input is not
 * changed. Docs are not touched (emails are allowed there), and credentials
 * are left for screenOutgoing to refuse.
 */
export declare function redactOutgoing<T extends {
    data: unknown;
}>(drafts: T[]): T[];
/**
 * Screen text bound for the team store (§7.8). Credentials block everywhere;
 * email addresses block in event data only (record redacts them first, R18). Findings name the item and the
 * rule, never the matched text. The event actor is not screened.
 */
export declare function screenOutgoing(items: ScreenItem[]): ScreenResult;
/** Most file names kept on one commit record. */
export declare const MAX_COMMIT_FILES = 200;
/**
 * The repo paths that are safe to store as the array they are stored in: any name that would fail the outgoing
 * screen, alone (a credential-shaped or email-shaped name) or next to the one kept before it (rule C), is left out
 * rather than failing the write, because git has already made the commit. Capped at MAX_COMMIT_FILES.
 */
export declare function screenedPaths(paths: string[]): string[];
/**
 * Whether record would store this event data: credentials screened as written, then everything as redacted.
 * For a value git already made, which is withheld rather than failing the write (R48).
 */
export declare function isStorable(data: unknown): boolean;
/** Lowercased name segments: split on `_ - .`, whitespace and camelCase; leading dashes dropped. */
export declare function segments(name: string): string[];
/** True for names like `access_token`, `apiKey`, `GITHUB_TOKEN`, `--token`. A bare `key` is not one. */
export declare function isCredentialName(name: string): boolean;
/** At least 16 characters, no whitespace, not all lowercase letters (after an optional `Bearer `/`token ` prefix). */
export declare function isTokenShaped(value: string): boolean;
/**
 * Screen items for an event's data: every string leaf and object key on its
 * own (so key words and tokens in unrelated fields never pair), plus a
 * structural finding for each R16 rule hit:
 * A. a token-shaped value under a credential-named key;
 * B. `{name|field|key|header|param|variable|env: <credential name>, value|val|secret|data|content: <token>}`;
 * C. a token-shaped array element right after a credential-name element (`['--token', tok]`);
 * D. a `Bearer <tok>` / `token <tok>` value under any key.
 */
export declare function dataItems(where: string, data: unknown): ScreenItem[];
