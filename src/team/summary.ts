import { openQuestions } from '../conductor/questions.js';
import { safeText } from '../text/safe.js';
import { list, holderName, type TeamView } from './check.js';
import { deriveStatus, isStale } from './claims.js';
import type { Actor } from './identity.js';

/** What the SessionStart summary is made from. Everything is read from the local clone; nothing here fetches. */
export interface SummaryContext {
  /** The current repo namespace, replayed; null outside a repo or without an identity. */
  view: TeamView | null;
  /** Whose summary it is; null without an identity. */
  actor: Pick<Actor, 'email'> | null;
  now: Date;
  staleMinutes: number;
  /** Local commits the team remote does not have yet. */
  unsynced: number;
  /** A team remote is configured but this machine's store has no remote. */
  notJoined: boolean;
  /** Why sync is stuck (a refused range or a rewritten upstream), or null. */
  syncProblem: string | null;
}

/** Most units one list names before "and N more". */
const SHOWN = 5;
/** Longest summary: a few short sentences, never a wall of text in the session's context. */
export const MAX_SUMMARY = 1500;
const MAX_PROBLEM = 300;

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/**
 * The SessionStart summary for the current repo: what you hold, what waits on you, whose claims went stale, and
 * what has not synced (§7.3, §7.4). Empty when there is nothing to report. Teammate text (ids, names, details) is
 * cleaned and capped; question text is never included, only counts and units.
 */
export function teamSummary(ctx: SummaryContext): string {
  const parts: string[] = [];
  if (ctx.notJoined) parts.push('a team remote is configured, but this machine has not joined the team store yet, so nothing syncs.');
  if (ctx.syncProblem) parts.push(`sync is stuck: ${safeText(ctx.syncProblem, MAX_PROBLEM)}`);
  if (ctx.view && ctx.actor) parts.push(...unitParts(ctx.view, ctx.actor.email, ctx.now, ctx.staleMinutes));
  if (ctx.unsynced > 0) parts.push(`${plural(ctx.unsynced, 'change', 'changes')} not synced yet.`);
  if (parts.length === 0) return '';
  const text = `harness team: ${parts.join(' ')}`;
  return text.length > MAX_SUMMARY ? `${text.slice(0, MAX_SUMMARY - 1)}…` : text;
}

function unitParts(view: TeamView, email: string, now: Date, staleMinutes: number): string[] {
  const held: string[] = [];
  const waiting: string[] = [];
  let questions = 0;
  const stale: Array<{ id: string; who: string }> = [];
  for (const [id, state] of [...view.units].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const claim = state.claim;
    if (!claim || deriveStatus(state, view.units, now, staleMinutes) === 'done') continue;
    const unit = safeText(id);
    if (claim.email === email) {
      if (state.awaiting_answer) {
        waiting.push(unit);
        questions += Math.max(1, openQuestions(state).length);
      } else {
        held.push(`${unit} (${safeText(state.stage)})`);
      }
    } else if (isStale(state, now, staleMinutes)) {
      stale.push({ id: unit, who: holderName(claim) });
    }
  }
  const parts: string[] = [];
  if (held.length) parts.push(`you hold ${list(held, SHOWN)}.`);
  if (waiting.length) parts.push(`${plural(questions, 'question waits', 'questions wait')} on you (${list(waiting, SHOWN)}).`);
  if (stale.length === 1) parts.push(`${stale[0]!.id} has a stale claim by ${stale[0]!.who}.`);
  else if (stale.length > 1) parts.push(`${list(stale.map((s) => `${s.id} (${s.who})`), SHOWN)} have stale claims.`);
  return parts;
}
