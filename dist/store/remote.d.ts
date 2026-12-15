/**
 * The host and repo path of a remote url, without userinfo or query. Null when
 * it cannot be parsed, or when a credential or query can't be told apart from
 * the path: a `:` with an `@` after it reads as `user:password@`, and a query
 * is dropped only after `.git`, since elsewhere it may be what names the repo.
 */
export declare function parseRemote(url: string): {
    host: string;
    repoPath: string;
} | null;
/**
 * The namespace segments for a parsed remote (R50): one form per repo where a
 * host has several, then every segment made safe as a store path.
 */
export declare function namespaceSegments(host: string, segments: string[]): string[];
