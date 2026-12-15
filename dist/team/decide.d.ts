import type { EventData, EventDraft } from '../store/events.js';
import type { UnitState } from '../store/state.js';
import { type StartWarning, type TeamView } from './check.js';
import type { Actor } from './identity.js';
export type ClaimData = EventData<'claim.taken'>;
export type WriteDecision = {
    kind: 'held';
} | {
    kind: 'resume';
    claim: ClaimData;
} | {
    kind: 'refused';
};
export type ClaimDecision = {
    kind: 'held';
} | {
    kind: 'resume';
    claim: ClaimData;
}
/** `info`: the warnings that only inform (R63), to show with the success. */
 | {
    kind: 'take';
    claim: ClaimData;
    info: StartWarning[];
} | {
    kind: 'confirm';
    warnings: StartWarning[];
};
/** May `actor` record work on this unit? The holder may; the same person's later session may, by moving the claim. */
export declare function decideWrite(state: UnitState, actor: Actor, now: Date, staleMinutes: number): WriteDecision;
/**
 * What claiming `unitId` (or starting it, when the view has no such unit) does. Someone who may already write is
 * never asked. Anyone else is asked about the warnings that ask until `acknowledge` matches their token; the
 * informational ones (multiple_claims, R63) never ask and are not acknowledged.
 */
export declare function decideClaim(unitId: string, actor: Actor, view: TeamView, now: Date, staleMinutes: number, acknowledge?: string): ClaimDecision;
/**
 * True when a write needs the claim: it records work, or `work` says it stands for some all the same (it captures
 * changed docs, or had a side effect, even when the drafts are only notes).
 */
export declare function needsClaim(drafts: EventDraft[], work: boolean): boolean;
/**
 * How to go on once the user agrees: `acknowledge` repeats the refused call with the token; `claim` claims with it
 * first, for the write tools, which take no token.
 */
export type ConfirmBy = 'acknowledge' | 'claim';
/** The call needs a claim the actor does not hold. Empty `warnings`: the unit is free and only has to be claimed. */
export declare class ClaimRequiredError extends Error {
    readonly id: string;
    /** Who was refused: the token is theirs alone. */
    readonly actor: Actor;
    readonly warnings: StartWarning[];
    readonly confirmBy: ConfirmBy;
    constructor(id: string, 
    /** Who was refused: the token is theirs alone. */
    actor: Actor, warnings: StartWarning[], confirmBy: ConfirmBy);
}
/** Only the owner (the claim holder's email, whatever the session) answers a unit's questions (§5 D4). */
export declare class NotOwnerError extends Error {
    constructor(id: string, claim: NonNullable<UnitState['claim']>);
}
