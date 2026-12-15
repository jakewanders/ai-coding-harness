import { createHash } from 'node:crypto';
import type { SourceKind } from './state.js';

/** Tracker-form id: `^[A-Z][A-Z0-9]+-\d+$`. Used for url templates and branch matching only. */
export const TRACKER_ID = /^[A-Z][A-Z0-9]+-\d+$/;
const TRACKER_TOKEN = /(?<![A-Z0-9])[A-Z][A-Z0-9]+-\d+(?![0-9])/g;

export function isTrackerId(s: string): boolean {
  return TRACKER_ID.test(s);
}

/** `local-` plus the first 8 hex of sha256 over the source text; stable for equal text. */
export function syntheticId(sourceText: string): string {
  return `local-${createHash('sha256').update(sourceText, 'utf8').digest('hex').slice(0, 8)}`;
}

/**
 * The id `unit start` gives a unit: the explicit id, else the ticket key, `pr-<number>`, or a synthetic id from the
 * source text (or ref). Null when there is nothing to derive one from: no id, and for a ticket no ref, for anything
 * else neither text nor ref (blank counts as none). Anything predicting start must use this.
 */
export function startUnitId(input: { source: SourceKind; ref?: string; id?: string; text?: string }): string | null {
  const { source, ref, id, text } = input;
  if (id !== undefined) return id;
  if (source === 'ticket') return ref?.trim() ? ref : null;
  const prNumber = source === 'pr' && ref ? /(\d+)\s*$/.exec(ref.trim())?.[1] : undefined;
  if (prNumber) return `pr-${prNumber}`;
  const content = text?.trim() ? text : ref?.trim() ? ref : null;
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
