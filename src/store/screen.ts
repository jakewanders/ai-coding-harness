import { KEY_ASSIGNMENT, KEY_WORDS, LONG_TOKEN, PEM } from '../hooks/credentials.js';

/** One outgoing text: `where` names it in findings; `kind` picks the rules that apply. */
export interface ScreenItem {
  where: string;
  text: string;
  kind: 'data' | 'doc';
  /** A structural finding made while flattening event data (rules A-D); reported as-is. */
  finding?: string;
}

export type ScreenResult = { ok: true } | { ok: false; findings: string[] };

/** Email-shaped strings; a `user@host:path` ssh remote is not one. */
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}(?![\w.-]*:[\w~/])/;

/** Raised by record/createUnit when outgoing content fails the screen. Nothing is written. */
export class ScreenError extends Error {
  readonly findings: string[];
  constructor(findings: string[]) {
    super(`refused to write to the team store: ${findings.join('; ')}`);
    this.name = 'ScreenError';
    this.findings = findings;
  }
}

function credentialRule(line: string): string | null {
  if (PEM.test(line)) return 'private key';
  if (KEY_ASSIGNMENT.test(line)) return 'credential assignment';
  if (LONG_TOKEN.test(line) && KEY_WORDS.test(line)) return 'long token next to a key word';
  return null;
}

const EMAIL_ALL = new RegExp(EMAIL.source, 'g');

/** Replace every email-shaped substring with `<email>`. */
export function redactEmails(text: string): string {
  return text.replace(EMAIL_ALL, '<email>');
}

function redactValue(v: unknown): unknown {
  if (typeof v === 'string') return redactEmails(v);
  if (Array.isArray(v)) return v.map(redactValue);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [redactEmails(k), redactValue(x)]));
  }
  return v;
}

/**
 * R18: email addresses in event data are redacted to `<email>` (every string
 * leaf and object key), not refused. Returns new drafts; the input is not
 * changed. Docs are not touched (emails are allowed there), and credentials
 * are left for screenOutgoing to refuse.
 */
export function redactOutgoing<T extends { data: unknown }>(drafts: T[]): T[] {
  return drafts.map((d) => ({ ...d, data: redactValue(d.data) }));
}

/**
 * Screen text bound for the team store (§7.8). Credentials block everywhere;
 * email addresses block in event data only (record redacts them first, R18). Findings name the item and the
 * rule, never the matched text. The event actor is not screened.
 */
export function screenOutgoing(items: ScreenItem[]): ScreenResult {
  const findings: string[] = [];
  for (const item of items) {
    const rules = new Set<string>();
    if (item.finding) rules.add(item.finding);
    item.text.split('\n').forEach((line) => {
      const cred = credentialRule(line);
      if (cred) rules.add(cred);
      if (item.kind === 'data' && EMAIL.test(line)) rules.add('email address');
    });
    for (const rule of rules) findings.push(`${item.where}: ${rule}`);
  }
  return findings.length ? { ok: false, findings } : { ok: true };
}

/** Most file names kept on one commit record. */
export const MAX_COMMIT_FILES = 200;

/**
 * The repo paths that are safe to store as the array they are stored in: any name that would fail the outgoing
 * screen, alone (a credential-shaped or email-shaped name) or next to the one kept before it (rule C), is left out
 * rather than failing the write, because git has already made the commit. Capped at MAX_COMMIT_FILES.
 */
export function screenedPaths(paths: string[]): string[] {
  const kept: string[] = [];
  for (const p of paths) {
    if (kept.length === MAX_COMMIT_FILES) break;
    if (p.length > 0 && p.length <= 500 && screenOutgoing(dataItems('file', [...kept.slice(-1), p])).ok) kept.push(p);
  }
  return kept;
}

/**
 * Whether record would store this event data: credentials screened as written, then everything as redacted.
 * For a value git already made, which is withheld rather than failing the write (R48).
 */
export function isStorable(data: unknown): boolean {
  if (!screenOutgoing(dataItems('event', data).map((it) => ({ ...it, kind: 'doc' as const }))).ok) return false;
  return screenOutgoing(dataItems('event', redactValue(data))).ok;
}

/** Lowercased name segments: split on `_ - .`, whitespace and camelCase; leading dashes dropped. */
export function segments(name: string): string[] {
  return name
    .replace(/^-+/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[_\-.\s]+/)
    .filter(Boolean)
    .map((s) => s.toLowerCase());
}

const CRED_WORDS = new Set(['token', 'secret', 'password', 'passwd', 'pwd', 'credential', 'credentials', 'apikey', 'bearer']);
const CRED_PAIRS = [['api', 'key'], ['private', 'key'], ['access', 'key'], ['secret', 'key'], ['client', 'secret']];

/** True for names like `access_token`, `apiKey`, `GITHUB_TOKEN`, `--token`. A bare `key` is not one. */
export function isCredentialName(name: string): boolean {
  const seg = segments(name);
  if (seg.some((s) => CRED_WORDS.has(s))) return true;
  return seg.some((s, i) => CRED_PAIRS.some(([a, b]) => s === a && seg[i + 1] === b));
}

/** At least 16 characters, no whitespace, not all lowercase letters (after an optional `Bearer `/`token ` prefix). */
export function isTokenShaped(value: string): boolean {
  const v = value.replace(/^(?:bearer|token)\s+/i, '');
  return v.length >= 16 && !/\s/.test(v) && !/^[a-z]+$/.test(v);
}

const PAIR_NAMES = new Set(['name', 'field', 'key', 'header', 'param', 'variable', 'env']);
const PAIR_VALUES = new Set(['value', 'val', 'secret', 'data', 'content']);
const HEADER = /^(Bearer|token)\s+\S{16,}$/i;

/**
 * Screen items for an event's data: every string leaf and object key on its
 * own (so key words and tokens in unrelated fields never pair), plus a
 * structural finding for each R16 rule hit:
 * A. a token-shaped value under a credential-named key;
 * B. `{name|field|key|header|param|variable|env: <credential name>, value|val|secret|data|content: <token>}`;
 * C. a token-shaped array element right after a credential-name element (`['--token', tok]`);
 * D. a `Bearer <tok>` / `token <tok>` value under any key.
 */
export function dataItems(where: string, data: unknown): ScreenItem[] {
  const out: ScreenItem[] = [];
  const flag = (at: string, finding: string): void => { out.push({ where: at, text: '', kind: 'data', finding }); };
  const walk = (v: unknown, at: string): void => {
    if (typeof v === 'string') {
      out.push({ where: at, text: v, kind: 'data' });
      if (HEADER.test(v)) flag(at, 'authorization header value');
    } else if (Array.isArray(v)) {
      v.forEach((x, i) => {
        walk(x, `${at}[${i}]`);
        const next = v[i + 1];
        if (typeof x === 'string' && typeof next === 'string' && isCredentialName(x.replace(/[=:]+$/, '')) && isTokenShaped(next)) {
          flag(`${at}[${i + 1}]`, 'credential after a credential-name argument');
        }
      });
    } else if (v && typeof v === 'object') {
      const obj = v as Record<string, unknown>;
      for (const [k, x] of Object.entries(obj)) {
        out.push({ where: `${at}.${k} (key)`, text: k, kind: 'data' });
        walk(x, `${at}.${k}`);
        if (typeof x === 'string' && isCredentialName(k) && isTokenShaped(x)) flag(`${at}.${k}`, `credential under key ${k}`);
      }
      const named = Object.entries(obj).some(([k, x]) => PAIR_NAMES.has(k) && typeof x === 'string' && isCredentialName(x));
      if (named) {
        for (const [k, x] of Object.entries(obj)) {
          if (PAIR_VALUES.has(k) && typeof x === 'string' && isTokenShaped(x)) flag(`${at}.${k}`, 'credential in a name/value pair');
        }
      }
    }
  };
  walk(data, `${where} data`);
  return out;
}
