import { createHash } from 'node:crypto';
import type { SourceKind } from './state.js';

const TRACKER_TOKEN = /(?<![A-Z0-9])[A-Z][A-Z0-9]+-\d+(?![0-9])/g;

/**
 * The pull's segment in a url or path, on the usual code hosts: `pull/7`, `pulls/7`, `pull-requests/7`,
 * `pullrequest/7`, `merge_requests/7`, a mailing-list host's `patches/7` and a review host's `+/7`.
 */
const PULL_PATH = /(?:^|\/)(?:pull|pulls|pull-requests|pullrequest|merge_requests|patches|\+)\/(\d{1,20})(?:\/|$)/i;
/**
 * A ref that is only a number: `7`, `#7`, `!7`, `PR #7`, `MR !7`, `mr 7`, and `owner/repo#7` or
 * `group/sub/project!7` at any depth. With source `pr`, `#` names the pull even where it could name an issue.
 */
const PULL_SHORT = /^(?:(?:(?:pr|mr)[ -]?)?[#!]?|(?:[\w.-]+\/)+[\w.-]+[#!])(\d{1,20})$/i;

/** The pull number a ref names. A query or fragment never does: it can hold a comment's id or a line. */
export function pullNumber(ref: string): string | undefined {
  const named = ref.trim();
  return PULL_SHORT.exec(named)?.[1] ?? PULL_PATH.exec(named.split(/[?#]/)[0]!)?.[1];
}

/** `local-` plus the first 8 hex of sha256 over the source text; stable for equal text. */
export function syntheticId(sourceText: string): string {
  return `local-${createHash('sha256').update(sourceText, 'utf8').digest('hex').slice(0, 8)}`;
}

/**
 * The id `unit start` gives a unit: the explicit id, else the ticket key, `pr-<number>`, or a synthetic id. For a
 * pr the synthetic id comes from the ref whenever there is one (two pulls can share a title), and from the text
 * only without a ref; for any other source from the text, else the ref. Null when there is nothing to derive one
 * from: no id, and for a ticket no ref, for anything else neither text nor ref (blank counts as none). Anything
 * predicting start must use this.
 */
export function startUnitId(input: { source: SourceKind; ref?: string; id?: string; text?: string }): string | null {
  const { source, ref, id, text } = input;
  if (id !== undefined) return id;
  if (source === 'ticket') return ref?.trim() ? ref : null;
  const prNumber = source === 'pr' && ref ? pullNumber(ref) : undefined;
  if (prNumber) return `pr-${prNumber}`;
  const hasText = Boolean(text?.trim());
  const hasRef = Boolean(ref?.trim());
  const content = source === 'pr' ? (hasRef ? ref! : hasText ? text! : null) : hasText ? text! : hasRef ? ref! : null;
  return content === null ? null : syntheticId(content);
}

/**
 * Unit id embedded in a branch name: the first tracker-form token, else a
 * known id that appears as a whole segment of the branch, else null.
 */
export function unitFromBranch(branch: string, knownIds: string[] = []): string | null {
  const token = branch.match(TRACKER_TOKEN)?.[0];
  if (token) return token;
  const segments = branch.split(/[\/_]/).flatMap((s) => [s, ...splitAroundKnown(s, knownIds)]);
  for (const id of knownIds) {
    if (branch === id || segments.includes(id)) return id;
  }
  return null;
}

/** Also match a known id followed by `-suffix`, e.g. `local-1a2b3c4d-thing`. */
function splitAroundKnown(segment: string, knownIds: string[]): string[] {
  return knownIds.filter((id) => segment === id || segment.startsWith(`${id}-`));
}

/** Lowercase ASCII slug: letters, digits and single dashes. */
export function slugify(title: string): string {
  return title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export const BRANCH_MAX = 60;

/** `<id>-<slug>` trimmed to 60 chars, never ending in a dash. */
export function branchNameFor(id: string, title: string): string {
  const slug = slugify(title);
  const full = slug ? `${id}-${slug}` : id;
  return full.slice(0, BRANCH_MAX).replace(/-+$/, '');
}
