import type { UnitState } from '../store/state.js';
import { idText, safeText } from '../text/safe.js';
import type { Actor } from './identity.js';
export { idText, safeText };
export type WarningCode = 'claimed_by_other' | 'stale_claim' | 'same_person_parallel' | 'depends_unfinished' | 'file_overlap' | 'multiple_claims' | 'waiting_on_you';
export interface StartWarning {
    code: WarningCode;
    message: string;
    /** Every unit id the warning is about (sanitized). The token covers all of them; shownWarnings caps them. */
    units: string[];
    /** For the claim warnings: the id of the claim they describe, so an acknowledgement dies when the holder changes. */
    claim?: string;
}
/** What the check reads: every unit in the namespace, replayed, and the files each is expected to touch or has touched. */
export interface TeamView {
    units: Map<string, UnitState>;
    ns: string;
    files: Map<string, {
        predicted: string[];
        committed: string[];
    }>;
    /** Units with committed events but no state to replay from them. Never free and never creatable. */
    unreadable?: Set<string>;
}
/** Whether a warning is one to ask the user about before going on. */
export declare const asksUser: (w: StartWarning) => boolean;
/** Most unit ids one response lists. */
export declare const MAX_LISTED = 20;
/** The holder's name, safe to show in messages. */
export declare function holderName(claim: Pick<NonNullable<UnitState['claim']>, 'name' | 'email'>): string;
/** Holder names that two or more people (emails) go by among these units' claims and creators. */
export declare function sharedNames(states: Iterable<UnitState>): Set<string>;
/** Who holds a claim, as status and list show it: the name, plus the email's local part when the name is shared. */
export declare function holderLabel(claim: Pick<NonNullable<UnitState['claim']>, 'name' | 'email'>, shared: Set<string>): string;
/** `a, b and c`; past `shown` items, `a, b and 7 more`. */
export declare function list(items: string[], shown?: number): string;
/** Warnings as a response carries them: each unit list capped. The token is computed over the full ones. */
export declare function shownWarnings(warnings: StartWarning[]): StartWarning[];
/** The dependencies a `unit depend` call adds: listed now and not recorded yet (R62). Repeats count once. */
export declare function addedDependencies(on: readonly string[], recorded: readonly string[]): string[];
/** The depends_unfinished warning for `id` waiting on `deps`: every one not done, or none when all are. */
export declare function unfinishedDependencies(id: string, deps: readonly string[], view: TeamView, now: Date, staleMinutes: number): StartWarning[];
/**
 * Every warning that applies to starting or claiming `unitId` as `actor` (§7.5). Pure: reads only `view`.
 * The unit may be absent from the view (a new id): the checks about the actor's other units still apply.
 * A holder is never warned about their own claim; callers decide whether to skip the check for a holder.
 */
export declare function checkStart(unitId: string, actor: Actor, view: TeamView, now: Date, staleMinutes: number): StartWarning[];
/**
 * The warnings worth stopping an edit, write or commit for (§7.5): the unit is now held by someone else, or by
 * your other active session. Nothing for an unclaimed unit; dependencies and overlap were accepted at claim time.
 */
export declare function editTimeWarnings(unitId: string, actor: Actor, view: TeamView, now: Date, staleMinutes: number): StartWarning[];
/**
 * A short token for "I saw these warnings and want to go on": sha256 over the unit, the actor's email and agent,
 * and the sorted code:unit and code:claim pairs of the full warnings that ask (informational ones are left out,
 * R63). Stable across warning order and idle time; it stops matching for another actor, another warning set, or
 * when a different holder takes the claim.
 */
export declare function ackToken(unitId: string, actor: Pick<Actor, 'email' | 'agent'>, warnings: StartWarning[]): string;
