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
 * remote or it cannot be parsed safely. Every segment is store-safe, see remote.ts (R50, R54).
 */
export declare function repoNamespace(remoteUrl: string | null, dirName: string): string;
/**
 * A repo namespace usable as a store path: `/`-separated segments that each
 * match NAMESPACE_SEGMENT, so none is empty, `.`, `..` or `.git` in any case.
 * Checked at the store boundary before anything is created.
 */
export declare function isSafeNamespace(ns: string): boolean;
/** What a namespace is, for a refusal. */
export declare const NAMESPACE_RULE = "a namespace is a host or `local` followed by at least one path segment, like `example.com/acme/web`, with no empty, `.`, `..` or `.git` segment";
/**
 * The one spelling of a typed namespace (R51, R55): the segment rules of a
 * namespace derived from a remote, then lower case, so a `repos:` key, a
 * ticket rule's repo or a `repo` input written like the url
 * (`dev.azure.com/org/project/_git/repo`, `example.test/My Project/web`) names
 * the same repo as its clones. Idempotent: a derived or `local/...` namespace
 * is returned unchanged. Null when the value cannot be one: fewer than two
 * segments, an empty segment, or a segment that is or decodes to `.`, `..` or
 * `.git` in any case (R57). The accepted cost: on a case-sensitive host, two
 * repos whose paths differ only in case share a namespace.
 */
export declare function canonicalNamespace(ns: string): string | null;
/** Local (never shared) data root: HARNESS_LOCAL, else `<home>/.harness/local`. */
export declare function localRoot(env?: NodeJS.ProcessEnv): string;
/**
 * Local cache root (never committed): HARNESS_CACHE, else a sibling of the
 * local root, which is `<home>/.harness/cache` by default.
 */
export declare function cacheRoot(env?: NodeJS.ProcessEnv): string;
