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
 * remote or it cannot be parsed safely. Every segment is store-safe, see remote.ts (R50).
 */
export function repoNamespace(remoteUrl: string | null, dirName: string): string {
  const fallback = `local/${dirName}`;
  if (!remoteUrl) return fallback;
  const url = remoteUrl.trim();
  if (!url) return fallback;

  const remote = parseRemote(url);
  if (!remote) return fallback;
  const { host, repoPath } = remote;

  const segments = repoPath
    .replace(/\.git\/?$/i, '')
    .split('/')
    .filter((s) => s.length > 0);
  if (segments.length < 2) return fallback;
  return canonicalNamespace(namespaceSegments(host.toLowerCase(), segments).join('/'));
}

/**
 * The one spelling of a namespace (R51): lower case. Namespaces derived from a
 * remote, `repos:` keys and typed namespaces all go through it, so letter case
 * never splits a repo. The accepted cost: on a case-sensitive host, two repos
 * whose paths differ only in case share a namespace.
 */
export function canonicalNamespace(ns: string): string {
  return ns.toLowerCase();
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
