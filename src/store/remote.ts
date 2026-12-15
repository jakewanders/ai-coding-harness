import { createHash } from 'node:crypto';
import { slugify } from './ids.js';

/** `[user@]host:path` */
const SCP_FORM = /^([\w.-]+@)?([\w.-]+):(?!\/\/)(.+)$/;
/** `scheme://[userinfo@]host[:port]/path`; the userinfo runs to the last `@` before the path. */
const URL_FORM = /^([a-z][a-z0-9+.-]*):\/\/(?:[^/]*@)?([\w.-]+)(:\d+)?\/(.+)$/i;

/**
 * The host and repo path of a remote url, without userinfo or query. Null when
 * it cannot be parsed, or when a credential or query can't be told apart from
 * the path: a `:` with an `@` after it reads as `user:password@`, and a query
 * is dropped only after `.git`, since elsewhere it may be what names the repo.
 */
export function parseRemote(url: string): { host: string; repoPath: string } | null {
  const scp = SCP_FORM.exec(url);
  if (scp) {
    const [, user, host, rest] = scp;
    const repoPath = withoutQuery(rest!, /\?/);
    if (repoPath === null) return null;
    // With no user before it, the host's own colon may be a password's; with one, the user may be an email.
    if (/:.*@/.test(user ? repoPath : `:${repoPath}`) || /^\/*[^/]+@/.test(repoPath)) return null;
    return { host: host!, repoPath };
  }
  const full = URL_FORM.exec(url);
  if (!full) return null;
  const [, scheme, host, port = '', rest] = full;
  // `#` starts a fragment in http(s) only; ssh and git paths may contain one.
  const repoPath = withoutQuery(rest!, /^https?$/i.test(scheme!) ? /[?#]/ : /\?/);
  if (repoPath === null || /:.*@/.test(`${port}/${repoPath}`)) return null;
  return { host: host!, repoPath };
}

function withoutQuery(repoPath: string, start: RegExp): string | null {
  const at = repoPath.search(start);
  if (at < 0) return repoPath;
  const named = repoPath.slice(0, at);
  return /\.git\/?$/i.test(named) ? named : null;
}

/**
 * The namespace segments for a parsed remote (R50): one form per repo where a
 * host has several, then every segment made safe as a store path.
 */
export function namespaceSegments(host: string, segments: string[]): string[] {
  const repo = devAzureRepo(host, segments) ?? [host, ...segments];
  return repo.map(safeSegment);
}

/**
 * `dev.azure.com/<org>/<project>/<repo>` for each clone url of that host and of
 * its older visualstudio.com names; null for anything else. A url without a
 * project means the project named after the repo.
 */
function devAzureRepo(host: string, segments: string[]): string[] | null {
  const canonical = 'dev.azure.com';
  if (host === 'ssh.dev.azure.com' || host === 'vs-ssh.visualstudio.com') {
    const ssh = /^v3\/([^/]+)\/([^/]+)\/([^/]+)$/i.exec(segments.join('/'));
    return ssh && [canonical, ...ssh.slice(1)];
  }
  const orgHost = /^([a-z0-9-]+)\.visualstudio\.com$/.exec(host)?.[1];
  const org = host === canonical ? segments[0] : orgHost;
  if (!org) return null;
  const rest = (orgHost ? segments : segments.slice(1)).join('/');
  const web = /^(?:DefaultCollection\/)?(?:([^/]+)\/)?_git\/([^/]+)$/i.exec(rest);
  return web && [canonical, org, web[1] ?? web[2]!, web[2]!];
}

/**
 * A segment percent-decoded once and in NFC, when the store's path rule takes
 * that; else its slug plus the first 6 hex of sha256 over the lowercased value,
 * so lossy names stay apart and case variants of one name share a hash.
 */
function safeSegment(raw: string): string {
  const name = percentDecode(raw).normalize('NFC');
  if (/^(?!\.)[A-Za-z0-9._-]+$/.test(name)) return name;
  const hash = createHash('sha256').update(name.toLowerCase(), 'utf8').digest('hex').slice(0, 6);
  return `${slugify(name) || 'repo'}-${hash}`;
}

function percentDecode(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}
