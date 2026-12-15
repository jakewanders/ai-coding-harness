/**
 * `harness team init|join|status` (§7.3). Init makes (or adopts) a local store and pushes it to an empty remote;
 * join clones a remote's store into team.path. Both check the store the way sync checks incoming history (R73)
 * before anything lands in team.path, then record team.remote and team.path in the user config. Every message is a
 * plain sentence naming the fix; every url shown has its credentials stripped.
 */
export interface CommandResult {
    code: number;
    out: string[];
    err: string[];
}
/** A url safe to print: no credentials, no control characters. */
export declare const shownUrl: (url: string) => string;
interface Setup {
    env: NodeJS.ProcessEnv;
    cwd: string;
    pluginRoot: string;
}
/**
 * The remote as git should store it: urls and scp-like `host:path` as given, local paths made absolute (a relative
 * path in remote.origin.url would resolve against the store, not where the command ran).
 */
export declare function normalizeRemote(remote: string, cwd: string, home: string): string;
/** `team init <remote>`: create (or adopt a solo) store at team.path and push it to an empty remote. */
export declare function initTeam(remote: string, s: Setup): CommandResult;
/** `team join <remote>`: clone the remote's store into team.path, check it like sync would, then sync once. */
export declare function joinTeam(remote: string, s: Setup): CommandResult;
/** `team status`: where the store is, how it syncs, and the SessionStart summary for the current repo. */
export declare function teamStatus(s: Setup & {
    now: Date;
}): CommandResult;
export {};
