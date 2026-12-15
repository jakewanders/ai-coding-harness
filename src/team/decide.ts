import type { EventData, EventDraft, EventType } from '../store/events.js';
import type { UnitState } from '../store/state.js';
import { ackToken, asksUser, checkStart, holderName, idText, type StartWarning, type TeamView } from './check.js';
import { claimRelation } from './claims.js';
import type { Actor } from './identity.js';

// The claim decisions (§7.4, §7.4a, §7.5). Pure: the store calls them under the write lock, and anything that has
// to predict the engine's answer calls the same functions.

export type ClaimData = EventData<'claim.taken'>;

export type WriteDecision = { kind: 'held' } | { kind: 'resume'; claim: ClaimData } | { kind: 'refused' };

export type ClaimDecision =
  | { kind: 'held' }
  | { kind: 'resume'; claim: ClaimData }
  /** `info`: the warnings that only inform (R63), to show with the success. */
  | { kind: 'take'; claim: ClaimData; info: StartWarning[] }
  | { kind: 'confirm'; warnings: StartWarning[] };

/** May `actor` record work on this unit? The holder may; the same person's later session may, by moving the claim. */
export function decideWrite(state: UnitState, actor: Actor, now: Date, staleMinutes: number): WriteDecision {
  const relation = claimRelation(state, actor, now, staleMinutes);
  if (relation === 'mine') return { kind: 'held' };
  if (relation !== 'mine_resume') return { kind: 'refused' };
  const claim = state.claim!;
  return { kind: 'resume', claim: { takeover_of: claim.id ?? null, acknowledged: claim.acknowledged } };
}

/**
 * What claiming `unitId` (or starting it, when the view has no such unit) does. Someone who may already write is
 * never asked. Anyone else is asked about the warnings that ask until `acknowledge` matches their token; the
 * informational ones (multiple_claims, R63) never ask and are not acknowledged.
 */
export function decideClaim(
  unitId: string,
  actor: Actor,
  view: TeamView,
  now: Date,
  staleMinutes: number,
  acknowledge?: string,
): ClaimDecision {
  const state = view.units.get(unitId);
  if (state) {
    const write = decideWrite(state, actor, now, staleMinutes);
    if (write.kind !== 'refused') return write;
  }
  const warnings = checkStart(unitId, actor, view, now, staleMinutes);
  const asks = warnings.filter(asksUser);
  if (asks.length && acknowledge !== ackToken(unitId, actor, asks)) return { kind: 'confirm', warnings: asks };
  const info = warnings.filter((w) => !asksUser(w));
  return { kind: 'take', claim: { takeover_of: state?.claim?.id ?? null, acknowledged: asks.map((w) => w.code) }, info };
}

const CLAIM_FREE: readonly EventType[] = ['answers.recorded', 'history.note', 'activity'];

/**
 * True when a write needs the claim: it records work, or `work` says it stands for some all the same (it captures
 * changed docs, or had a side effect, even when the drafts are only notes).
 */
export function needsClaim(drafts: EventDraft[], work: boolean): boolean {
  return work || drafts.some((d) => !CLAIM_FREE.includes(d.type));
}

/**
 * How to go on once the user agrees: `acknowledge` repeats the refused call with the token; `claim` claims with it
 * first, for the write tools, which take no token.
 */
export type ConfirmBy = 'acknowledge' | 'claim';

/** The call needs a claim the actor does not hold. Empty `warnings`: the unit is free and only has to be claimed. */
export class ClaimRequiredError extends Error {
  constructor(
    readonly id: string,
    /** Who was refused: the token is theirs alone. */
    readonly actor: Actor,
    readonly warnings: StartWarning[],
    readonly confirmBy: ConfirmBy,
  ) {
    super(`unit "${idText(id)}" needs a claim by this agent`);
    this.name = 'ClaimRequiredError';
  }
}

/** Only the owner (the claim holder's email, whatever the session) answers a unit's questions (§5 D4). */
export class NotOwnerError extends Error {
  constructor(id: string, claim: NonNullable<UnitState['claim']>) {
    super(`questions on ${idText(id)} are for its owner, ${holderName(claim)}; only they can answer`);
    this.name = 'NotOwnerError';
  }
}
