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

/** Screen items for every string leaf of an event's data, so key words and tokens only pair within one value. */
export function dataItems(where: string, data: unknown): ScreenItem[] {
  const out: ScreenItem[] = [];
  const walk = (v: unknown, at: string): void => {
    if (typeof v === 'string') out.push({ where: at, text: v, kind: 'data' });
    else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${at}[${i}]`));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { walk(k, `${at}.${k} (key)`); walk(x, `${at}.${k}`); }
  };
  walk(data, `${where} data`);
  return out;
}
