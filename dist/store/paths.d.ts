/** Home directory used for `~` handling: HARNESS_HOME wins, then the OS home. */
export declare function defaultHome(env?: NodeJS.ProcessEnv): string;
/** Collapse an absolute path under `home` to the `~/...` form; others pass through. */
export declare function homeRelative(abs: string, home?: string): string;
/** Expand a `~` or `~/...` path under `home`; other paths pass through. */
export declare function expandHome(p: string, home?: string): string;
/**
 * Team store location: env HARNESS_VAULT, then the configured `team.path`,
 * then `~/.harness/team` under HARNESS_HOME (or the OS home).
 */
export declare function vaultRoot(env?: NodeJS.ProcessEnv, teamPath?: string | null): string;
/**
 * The `<dir>` segment of a `local/...` namespace (R21): the folder name when it
 * is already a slug, else its slug (or `repo` when nothing survives) plus the
 * first 6 hex of sha256 over the raw name, so lossy slugs never collide
 * (`My Repo` -> `my-repo-<hash>`, `日本` -> `repo-<hash>`).
 */
export declare function localDirSegment(folder: string): string;
/**
 * `<host>/<owner>/<name>` from an origin remote url (ssh scp-style, ssh://,
 * https://, with or without `.git`), or `local/<dirName>` when there is no
 * remote or it cannot be parsed.
 */
export declare function repoNamespace(remoteUrl: string | null, dirName: string): string;
/** Directory holding a unit's records inside the vault. */
export declare function unitDir(vault: string, ns: string, id: string): string;
/** Local (never shared) data root: HARNESS_LOCAL, else `<home>/.harness/local`. */
export declare function localRoot(env?: NodeJS.ProcessEnv): string;
/**
 * Local cache root (never committed): HARNESS_CACHE, else a sibling of the
 * local root, which is `<home>/.harness/cache` by default.
 */
export declare function cacheRoot(env?: NodeJS.ProcessEnv): string;
