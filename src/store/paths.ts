import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { slugify } from './ids.js';
import { namespaceSegments, parseRemote } from './remote.js';

/** Home directory used for `~` handling: HARNESS_HOME wins, then the OS home. */
export function defaultHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.HARNESS_HOME || os.homedir();
}

/** Collapse an absolute path under `home` to the `~/...` form; others pass through. */
export function homeRelative(abs: string, home: string = defaultHome()): string {
  const h = home.replace(/\/+$/, '');
  if (abs === h) return '~';
  if (abs.startsWith(h + path.sep)) return '~' + abs.slice(h.length);
  return abs;
}

/** Expand a `~` or `~/...` path under `home`; other paths pass through. */
export function expandHome(p: string, home: string = defaultHome()): string {
  if (p === '~') return home;
  if (p.startsWith('~/')) return path.join(home, p.slice(2));
  return p;
}

/**
 * Team store location: env HARNESS_VAULT, then the configured `team.path`,
 * then `~/.harness/team` under HARNESS_HOME (or the OS home).
 */
export function vaultRoot(env: NodeJS.ProcessEnv = process.env, teamPath?: string | null): string {
  if (env.HARNESS_VAULT) return env.HARNESS_VAULT;
  const home = defaultHome(env);
  if (teamPath) return expandHome(teamPath, home);
  return path.join(home, '.harness', 'team');
}

/**
 * The `<dir>` segment of a `local/...` namespace (R21): the folder name when it
 * is already a slug, else its slug (or `repo` when nothing survives) plus the
 * first 6 hex of sha256 over the raw name, so lossy slugs never collide
 * (`My Repo` -> `my-repo-<hash>`, `日本` -> `repo-<hash>`).
 */
export function localDirSegment(folder: string): string {
  const slug = slugify(folder);
  if (slug === folder) return slug;
  return `${slug || 'repo'}-${createHash('sha256').update(folder, 'utf8').digest('hex').slice(0, 6)}`;
}

/**
 * `<host>/<owner>/<name>` from an origin remote url (ssh scp-style, ssh://,
 * https://, with or without `.git`), or `local/<dirName>` when there is no
 * remote or it cannot be parsed safely. Every segment is store-safe, see remote.ts (R50, R54).
 */
export function repoNamespace(remoteUrl: string | null, dirName: string): string {
  const fallback = `local/${dirName}`;
  if (!remoteUrl) return fallback;
  const url = remoteUrl.trim();
  if (!url) return fallback;

  const remote = parseRemote(url);
  if (!remote) return fallback;
  const segments = remote.repoPath
    .replace(/\.git\/?$/i, '')
    .split('/')
    .filter((s) => s.length > 0);
  if (segments.length < 2) return fallback;
  return fromSegments(remote.host, segments);
}

/** Lower case (R51) over the store-safe segments of a host and its repo path (R50). */
function fromSegments(host: string, segments: string[]): string {
  return namespaceSegments(host.toLowerCase(), segments).join('/').toLowerCase();
}

/**
 * One namespace segment as the store takes it (R57): ASCII letters, digits, `.`, `_` and `-`, not starting with a
 * dot; or an ssh home, `~` and 8 lowercase hex (R72).
 */
const NAMESPACE_SEGMENT = /^(?:(?!\.)[A-Za-z0-9._-]+|~[0-9a-f]{8})$/;

/**
 * A repo namespace usable as a store path: `/`-separated segments that each
 * match NAMESPACE_SEGMENT, so none is empty, `.`, `..` or `.git` in any case.
 * Checked at the store boundary before anything is created.
 */
export function isSafeNamespace(ns: string): boolean {
  return typeof ns === 'string' && ns.length > 0 && ns.length <= 1000 && ns.split('/').every((seg) => NAMESPACE_SEGMENT.test(seg));
}

/** What a namespace is, for a refusal. */
export const NAMESPACE_RULE = 'a namespace is a host or `local` followed by at least one path segment, like `example.com/acme/web`, with no empty, `.`, `..` or `.git` segment';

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
export function canonicalNamespace(ns: string): string | null {
  const parts = ns.replace(/\/+$/, '').split('/');
  if (parts.length < 2 || parts.some((p) => p === '' || hostile(p))) return null;
  const out = fromSegments(parts[0]!, parts.slice(1));
  return isSafeNamespace(out) ? out : null;
}

/** A typed segment that names the store's own git data or a relative step, also once decoded. */
function hostile(segment: string): boolean {
  let decoded = segment;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    // kept as typed
  }
  return [segment, decoded].some((s) => s.split(/[/\\]/).some((p) => p === '.' || p === '..' || p.toLowerCase() === '.git'));
}

/** Local (never shared) data root: HARNESS_LOCAL, else `<home>/.harness/local`. */
export function localRoot(env: NodeJS.ProcessEnv = process.env): string {
  if (env.HARNESS_LOCAL) return env.HARNESS_LOCAL;
  return path.join(defaultHome(env), '.harness', 'local');
}

/**
 * Local cache root (never committed): HARNESS_CACHE, else a sibling of the
 * local root, which is `<home>/.harness/cache` by default.
 */
export function cacheRoot(env: NodeJS.ProcessEnv = process.env): string {
  if (env.HARNESS_CACHE) return env.HARNESS_CACHE;
  return path.join(path.dirname(localRoot(env)), 'cache');
}
