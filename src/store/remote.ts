import { createHash } from 'node:crypto';
import { slugify } from './ids.js';
import { screenOutgoing } from './screen.js';

/** Strict `[user@]host:path`: not `host::address` (a remote helper) and not `host://`. */
const SCP_FORM = /^([\w.-]+@)?([\w.-]+):(?!:|\/\/)(.+)$/;
/** `scheme://[userinfo@]host[:port]/path` for the schemes git clones over; the userinfo runs to the last `@` before the path. */
const URL_FORM = /^(https?|ssh|git):\/\/(?:([^/]*)@)?([\w.-]+)(:\d+)?\/(.+)$/i;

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
export function parseRemote(url: string): ParsedRemote | null {
  const scp = SCP_FORM.exec(url);
  if (scp) {
    const [, user, host, rest] = scp;
    const forms = decodings(rest!);
    if (forms === null || queried(forms)) return null;
    const inPath = (p: string) =>
      // With no user before it, the host's own colon may be a password's; with one, the user may be an email.
      /:.*@/.test(user ? p : `:${p}`) || /^\/*[^/]+@/.test(p) || HOST_AFTER_AT.test(p);
    if (forms.some(inPath)) return null;
    const repoPath = homeOf(rest!, user?.slice(0, -1));
    return repoPath === null ? null : { host: host!, repoPath };
  }
  const full = URL_FORM.exec(url);
  if (!full) return null;
  const [, scheme, userinfo, host, port = '', rest] = full;
  const http = /^https?$/i.test(scheme!);
  if (rest!.includes('?')) return null;
  let path = rest!;
  // `#` starts a fragment in http(s) only; ssh and git paths may contain one.
  const hash = http ? path.indexOf('#') : -1;
  if (hash >= 0) {
    path = path.slice(0, hash);
    if (!/\.git\/?$/i.test(path)) return null;
  }
  const forms = decodings(path);
  if (forms === null || queried(forms)) return null;
  // `/@host.tld` too: a userinfo holding a `/` leaves its first part as the host (`https://tok/@host.test/o/r`).
  const inPath = (p: string) => /:.*@/.test(`${port}/${p}`) || /[^/]@/.test(p) || HOST_AFTER_AT.test(p);
  if (forms.some(inPath)) return null;
  // Over http the userinfo is a credential, never a home directory's owner.
  const user = /^ssh$/i.test(scheme!) && userinfo ? userinfo.split(':')[0] : undefined;
  const repoPath = homeOf(path, user);
  return repoPath === null ? null : { host: host!, repoPath };
}

/**
 * `raw` and each percent-decoding of it, until decoding changes nothing (R71): a value encoded twice hides its
 * credential from a single decode. Every valid `%XX` run decodes on its own, as UTF-8 bytes, so a malformed escape
 * elsewhere never switches decoding off. Null when it still changes after 8 rounds, when a `%` is left at the
 * end, or when a round decodes an escape that is not UTF-8: none can be told apart from an escape hiding something.
 */
function decodings(raw: string): string[] | null {
  const out = [raw];
  for (let i = 0; i < 8; i++) {
    const last = out.at(-1)!;
    const next = decodeEscapes(last);
    if (next === last) return last.includes('%') ? null : out;
    // An escape that is not UTF-8 (overlong, truncated, a lone byte) decodes to U+FFFD: what it meant can't be told.
    if (replaced(next) > replaced(last)) return null;
    out.push(next);
  }
  return null;
}

const replaced = (value: string): number => value.split('\uFFFD').length - 1;

/** Each run of valid `%XX` escapes decoded as UTF-8 bytes (an invalid sequence becomes U+FFFD); anything else kept. */
function decodeEscapes(value: string): string {
  return value.replace(/(?:%[0-9a-f]{2})+/gi, (run) => Buffer.from(run.replace(/%/g, ''), 'hex').toString('utf8'));
}

/** A query anywhere, or a `#` that only decoding produced: either may hold a token, so the url names no repo. */
function queried(forms: string[]): boolean {
  const hashes = (v: string) => v.split('#').length;
  return forms.some((f) => f.includes('?') || hashes(f) > hashes(forms[0]!));
}

/** An `@` before something shaped like a host name: the end of a userinfo, not part of a repo name. */
const HOST_AFTER_AT = /@[\w-]+(?:\.[\w-]+)+(?=[/:]|$)/;

/**
 * `~/x` as `~<hash>/x` (R58, R72): the same path under two users' homes is two repos, and the user name never
 * reaches a committed path. The hash is the first 8 hex of sha256 over the lowercased user. Null when the user is
 * unknown.
 */
function homeOf(repoPath: string, user: string | undefined): string | null {
  const home = /^\/*~(?=\/|$)/.exec(repoPath);
  if (!home) return repoPath;
  if (!user) return null;
  return `~${createHash('sha256').update(user.toLowerCase(), 'utf8').digest('hex').slice(0, 8)}${repoPath.slice(home[0].length)}`;
}

/** The segment homeOf gives an ssh user's home; the store takes it as it is. */
export const HOME_SEGMENT = /^~[0-9a-f]{8}$/;

/**
 * A remote url as safe to print: userinfo, query and fragment hidden, and a
 * remote helper or anything still credential-shaped not shown at all.
 */
export function displayRemote(url: string): string {
  if (url.includes('::')) return '(a remote helper, not shown)';
  const scheme = /^([a-z][a-z0-9+.-]*:\/\/)(.*)$/is.exec(url);
  const shown = (scheme ? scheme[1]! + scheme[2]!.replace(/^.*@/s, '***@') : url.replace(/^[^/]*@/, '***@')).replace(/[?#].*$/s, '?***');
  return screenOutgoing([{ where: 'remote', text: shown, kind: 'doc' }]).ok && !/[\p{Cc}]/u.test(shown) ? shown : '(not shown: it may hold a credential)';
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
 * its older visualstudio.com names, including the `_full`, `_optimized` and `_ssh` forms; null for anything else. A url without a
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
  // `_git/_full/` and `_git/_optimized/` are clone variants of `_git/`; `_ssh/` is the legacy ssh path (R58). No
  // project is named `_git` or `_ssh`, so `_git/_git/x` is not one, and a namespace this returns is its own canonical form.
  const web = /^(?:DefaultCollection\/)?(?:(?!(?:_git|_ssh)\/)([^/]+)\/)?(?:_git\/(?:_full\/|_optimized\/)?|_ssh\/)([^/]+)$/i.exec(rest);
  return web && [canonical, org, web[1] ?? web[2]!, web[2]!];
}

/**
 * A segment percent-decoded once and in NFC, when the store's path rule takes
 * that (an ssh home's `~<hash>` included); else its slug plus the first 6 hex of sha256 over the lowercased value,
 * so lossy names stay apart and case variants of one name share a hash.
 */
function safeSegment(raw: string): string {
  const name = percentDecode(raw).normalize('NFC');
  if (/^(?!\.)[A-Za-z0-9._-]+$/.test(name) || HOME_SEGMENT.test(name.toLowerCase())) return name;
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
