import { UNSAFE_CHARS } from '../store/local.js';

const UNSAFE_ALL = new RegExp(UNSAFE_CHARS.source, 'gu');
const MAX_TEXT = 60;
/** Longest question shown. */
const MAX_QUESTION = 2000;

/** Text that came from a teammate's event: control characters removed, whitespace collapsed, length capped. */
export function safeText(raw: string, max = MAX_TEXT): string {
  const clean = raw.replace(UNSAFE_ALL, ' ').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  // Never cut through a surrogate pair: the half left would be cleaned away when the text is read again.
  return `${clean.slice(0, max - 1).replace(/\p{Cs}$/u, '')}…`;
}

/** The longest teammate-set mode and branch a status line shows. */
export const MAX_MODE_SHOWN = 100;
export const MAX_BRANCH_SHOWN = 200;

/**
 * A unit's mode and branch as status lines and their data show them: both come from events a teammate may have
 * written, so they are cleaned and capped like names.
 */
export function shownFields(s: { mode: string; branch: string | null }): { mode: string; branch: string | null } {
  return { mode: safeText(s.mode, MAX_MODE_SHOWN), branch: s.branch === null ? null : safeText(s.branch, MAX_BRANCH_SHOWN) };
}

/** An id for an instruction or a response: unsafe characters replaced, never shortened or respaced (ids are bounded). */
export function idText(id: string): string {
  return id.replace(UNSAFE_ALL, ' ');
}

/**
 * A question as it is shown. An answer is matched on this form, so answering under the shown text counts even
 * when cleaning or the cap changed it.
 */
export function questionText(question: string): string {
  return safeText(question, MAX_QUESTION);
}
