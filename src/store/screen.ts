import { KEY_ASSIGNMENT, KEY_WORDS, LONG_TOKEN, PEM } from '../hooks/credentials.js';

/** One outgoing text: `where` names it in findings; `kind` picks the rules that apply. */
export interface ScreenItem {
  where: string;
  text: string;
  kind: 'data' | 'doc';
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

/**
 * Screen text bound for the team store (§7.8). Credentials block everywhere;
 * email addresses block in event data only. Findings name the item and the
 * rule, never the matched text. The event actor is not screened.
 */
export function screenOutgoing(items: ScreenItem[]): ScreenResult {
  const findings: string[] = [];
  for (const item of items) {
    const rules = new Set<string>();
    item.text.split('\n').forEach((line) => {
      const cred = credentialRule(line);
      if (cred) rules.add(cred);
      if (item.kind === 'data' && EMAIL.test(line)) rules.add('email address');
    });
    for (const rule of rules) findings.push(`${item.where}: ${rule}`);
  }
  return findings.length ? { ok: false, findings } : { ok: true };
}

/** A short identifier-like string (a key name or a `field`/`name` value), never prose. */
const IDENT = /^[A-Za-z0-9_.-]{1,40}$/;
/** An identifier that names a credential (`api_key`, `db.password`, `token`). */
const KEY_NAME = /(api[_-]?key|secret|token|password|passwd|pwd|credential|(?:^|[_.-])key(?:$|[_.-]))/i;

/**
 * Screen items for an event's data: every string leaf (and object key) on its
 * own, so key words and tokens in unrelated fields don't pair up; plus each
 * value joined to its parent key (`token: <value>`) and to any credential-named
 * sibling value (the `{field: 'api_key', value: ...}` pattern), so a secret
 * stored under a key-word name is still caught.
 */
export function dataItems(where: string, data: unknown): ScreenItem[] {
  const out: ScreenItem[] = [];
  const add = (at: string, text: string): void => { out.push({ where: at, text, kind: 'data' }); };
  const walk = (v: unknown, at: string, key: string | null): void => {
    if (typeof v === 'string') {
      add(at, v);
      if (key !== null && IDENT.test(key)) add(at, `${key}: ${v}`);
    } else if (Array.isArray(v)) {
      v.forEach((x, i) => walk(x, `${at}[${i}]`, key));
    } else if (v && typeof v === 'object') {
      const entries = Object.entries(v);
      const names = entries.filter(([, x]) => typeof x === 'string' && IDENT.test(x) && KEY_NAME.test(x));
      for (const [k, x] of entries) {
        add(`${at}.${k} (key)`, k);
        walk(x, `${at}.${k}`, k);
        if (typeof x !== 'string') continue;
        for (const [nk, name] of names) if (nk !== k) add(`${at}.${k}`, `${name as string}: ${x}`);
      }
    }
  };
  walk(data, `${where} data`, null);
  return out;
}
