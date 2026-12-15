import { type TeamView } from './check.js';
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
/** Longest summary: a few short sentences, never a wall of text in the session's context. */
export declare const MAX_SUMMARY = 1500;
/**
 * The SessionStart summary for the current repo: what you hold, what waits on you, whose claims went stale, and
 * what has not synced (§7.3, §7.4). Empty when there is nothing to report. Teammate text (ids, names, details) is
 * cleaned and capped; question text is never included, only counts and units.
 */
export declare function teamSummary(ctx: SummaryContext): string;
