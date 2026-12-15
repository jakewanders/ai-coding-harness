/** A parsed remote: its host and repo path, with no userinfo, query or fragment. */
export interface ParsedRemote {
    host: string;
    repoPath: string;
}
/**
 * The host and repo path of a remote url (R54), or null. Only https, http, ssh
 * and git urls and the strict scp form parse; a remote helper, a file path or
 * any other scheme is null, like a repo with no remote. Null too when a
 * credential could sit in the path, checked on the raw path and on every
 * percent-decoding of it down to a fixed point (null if a `%` is left, R71): a `:` with an `@` after it reads as `user:password@`,
 * and an `@` inside a url path segment may end a userinfo that held a `/`. Any
 * query, raw or encoded, is null (R58), since it may be what names the repo or
 * hold a token, and so is a `#` that only decoding produces; a raw http
 * fragment is dropped only after `.git`. A path relative to the ssh
 * user's home (`~/...`) names that user (`~user/...`), and is null without one.
 */
export declare function parseRemote(url: string): ParsedRemote | null;
/** The segment homeOf gives an ssh user's home; the store takes it as it is. */
export declare const HOME_SEGMENT: RegExp;
/**
 * A remote url as safe to print: userinfo, query and fragment hidden, and a
 * remote helper or anything still credential-shaped not shown at all.
 */
export declare function displayRemote(url: string): string;
/**
 * The namespace segments for a parsed remote (R50): one form per repo where a
 * host has several, then every segment made safe as a store path.
 */
export declare function namespaceSegments(host: string, segments: string[]): string[];
