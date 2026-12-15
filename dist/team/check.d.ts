import type { UnitState } from '../store/state.js';
import type { Actor } from './identity.js';
export type WarningCode = 'claimed_by_other' | 'stale_claim' | 'same_person_parallel' | 'depends_unfinished' | 'file_overlap' | 'multiple_claims' | 'waiting_on_you';
export interface StartWarning {
    code: WarningCode;
    message: string;
    /** Unit ids the warning is about (sanitized). */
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
/** Text that came from a teammate's event: control characters removed, whitespace collapsed, length capped. */
export declare function safeText(raw: string, max?: number): string;
/** An id for an instruction or a response: unsafe characters replaced, never shortened or respaced (ids are bounded). */
export declare function idText(id: string): string;
/** The holder's name, safe to show in messages. */
export declare function holderName(claim: NonNullable<UnitState['claim']>): string;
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
 * A short token for "I saw these warnings and want to go on": sha256 over the unit, the sorted codes, the sorted
 * units and, for claim warnings, the sorted claim ids. Stable across warning order and idle time; it stops
 * matching when a different holder takes the claim.
 */
export declare function ackToken(unitId: string, warnings: StartWarning[]): string;
