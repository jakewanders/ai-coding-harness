import type { HarnessConfig } from '../config/schema.js';
import type { UnitState } from '../store/state.js';
import type { Actor } from './identity.js';
export type UnitStatus = 'ready' | 'in_progress' | 'waiting_on_human' | 'blocked' | 'stale' | 'done';
/** Board column order (§7.4). */
export declare const STATUS_ORDER: readonly UnitStatus[];
/** Minutes without activity after which a claim is stale: `team.stale_after_minutes`, else the built-in default. */
export declare function staleMinutesOf(config: HarnessConfig): number;
/** Latest activity ISO string for a person (optionally one agent), or null. */
export declare function lastActivity(state: UnitState, email: string, agent?: string): string | null;
/**
 * When the claim holder (any session) was last active, by the same rule isStale uses (ms, never later than now),
 * or null with no claim or no time to trust. The board shows this, so "stale" never sits beside "active just now".
 */
export declare function claimActivityAt(state: UnitState, now: Date): number | null;
/** True when the unit has a claim whose holder has had no event for more than `staleMinutes`. */
export declare function isStale(state: UnitState, now: Date, staleMinutes: number): boolean;
/**
 * Minutes since the claim holder was last active (Infinity when no time can be trusted, or no claim).
 * By default any session of the holder counts; `agentOnly` looks at the holding session alone.
 */
export declare function claimIdleMinutes(state: UnitState, now: Date, agentOnly?: boolean): number;
/** Whether `actor` holds the unit's claim: the same person and the same session. */
export declare function holdsClaim(state: UnitState, actor: Pick<Actor, 'email' | 'agent'>): boolean;
export type ClaimRelation = 'none' | 'mine' | 'mine_resume' | 'mine_parallel' | 'other_active' | 'other_stale';
/** How the actor relates to the unit's claim (§7.4a). */
export declare function claimRelation(state: UnitState, actor: Actor, now: Date, staleMinutes: number): ClaimRelation;
/** Reached wrap_up and reported it done (§7.4). */
export declare function isDone(state: UnitState): boolean;
/** The derived board status, first match wins (§7.4). */
export declare function deriveStatus(state: UnitState, others: Map<string, UnitState>, now: Date, staleMinutes: number): UnitStatus;
