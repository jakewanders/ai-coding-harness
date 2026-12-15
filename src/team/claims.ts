import { MAX_BUILD_FAILURES, MAX_OTHER_FAILURES, MAX_REVIEW_CYCLES } from '../conductor/limits.js';
import { stageReports } from '../conductor/questions.js';
import { DEFAULTS } from '../config/defaults.js';
import type { HarnessConfig } from '../config/schema.js';
import type { UnitState } from '../store/state.js';
import type { Actor } from './identity.js';

export type UnitStatus = 'ready' | 'in_progress' | 'waiting_on_human' | 'blocked' | 'stale' | 'done';

/** Board column order (§7.4). */
export const STATUS_ORDER: readonly UnitStatus[] = ['ready', 'in_progress', 'waiting_on_human', 'blocked', 'stale', 'done'];

/** The same person's other session counts as a parallel agent while the holder was active within this many minutes. */
const SAME_PERSON_ACTIVE_MINUTES = 15;

const MS_PER_MIN = 60_000;

/** Minutes without activity after which a claim is stale: `team.stale_after_minutes`, else the built-in default. */
export function staleMinutesOf(config: HarnessConfig): number {
  return config.team?.stale_after_minutes ?? DEFAULTS.team!.stale_after_minutes!;
}

/** Latest activity ISO string for a person (optionally one agent), or null. */
export function lastActivity(state: UnitState, email: string, agent?: string): string | null {
  let latest: string | null = null;
  for (const a of state.last_activity ?? []) {
    if (a.email !== email || (agent !== undefined && a.agent !== agent)) continue;
    if (latest === null || Date.parse(a.at) > Date.parse(latest)) latest = a.at;
  }
  return latest;
}

/**
 * The activity time the staleness rule trusts (R23 amended), in ms and never later than now, or null when none can
 * be trusted. A future activity time is a skewed clock, not proof of life: it is ignored for claim.at.
 */
function trustedMs(at: string | null, claimAt: string, now: Date): number | null {
  const act = at === null ? NaN : Date.parse(at);
  const t = Number.isNaN(act) || act > now.getTime() ? Date.parse(claimAt) : act;
  return Number.isNaN(t) ? null : Math.min(t, now.getTime());
}

/** Idle milliseconds since the holder was last active, or Infinity when no timestamp can be trusted. */
function idleMs(at: string | null, claimAt: string, now: Date): number {
  const t = trustedMs(at, claimAt, now);
  return t === null ? Infinity : now.getTime() - t;
}

/**
 * When the claim holder (any session) was last active, by the same rule isStale uses (ms, never later than now),
 * or null with no claim or no time to trust. The board shows this, so "stale" never sits beside "active just now".
 */
export function claimActivityAt(state: UnitState, now: Date): number | null {
  const claim = state.claim;
  return claim ? trustedMs(lastActivity(state, claim.email), claim.at, now) : null;
}

/** True when the unit has a claim whose holder has had no event for more than `staleMinutes`. */
export function isStale(state: UnitState, now: Date, staleMinutes: number): boolean {
  const claim = state.claim;
  if (!claim) return false;
  return idleMs(lastActivity(state, claim.email), claim.at, now) > staleMinutes * MS_PER_MIN;
}

/**
 * Minutes since the claim holder was last active (Infinity when no time can be trusted, or no claim).
 * By default any session of the holder counts; `agentOnly` looks at the holding session alone.
 */
export function claimIdleMinutes(state: UnitState, now: Date, agentOnly = false): number {
  const claim = state.claim;
  if (!claim) return Infinity;
  return idleMs(lastActivity(state, claim.email, agentOnly ? claim.agent : undefined), claim.at, now) / MS_PER_MIN;
}

/** Whether `actor` holds the unit's claim: the same person and the same session. */
export function holdsClaim(state: UnitState, actor: Pick<Actor, 'email' | 'agent'>): boolean {
  return state.claim?.email === actor.email && state.claim.agent === actor.agent;
}

export type ClaimRelation = 'none' | 'mine' | 'mine_resume' | 'mine_parallel' | 'other_active' | 'other_stale';

/** How the actor relates to the unit's claim (§7.4a). */
export function claimRelation(state: UnitState, actor: Actor, now: Date, staleMinutes: number): ClaimRelation {
  const claim = state.claim;
  if (!claim) return 'none';
  if (claim.email === actor.email) {
    if (claim.agent === actor.agent) return 'mine';
    const idleMin = idleMs(lastActivity(state, claim.email, claim.agent), claim.at, now) / MS_PER_MIN;
    return idleMin > SAME_PERSON_ACTIVE_MINUTES ? 'mine_resume' : 'mine_parallel';
  }
  return isStale(state, now, staleMinutes) ? 'other_stale' : 'other_active';
}

/** Reached wrap_up and reported it done (§7.4). */
export function isDone(state: UnitState): boolean {
  return state.stage === 'wrap_up' && state.reports?.wrap_up?.at(-1)?.outcome === 'done';
}

/** The standalone flows a unit can be created for, and end with, on their own (R64). */
const FINISHING_FLOWS: readonly string[] = ['inspect', 'screen'];

/**
 * A unit that only ever ran a standalone flow (inspect, screen), whose last flow report is done and whose claim is
 * released (R64). The marker is the work itself, not the id: still at define, never advanced, no commits and no
 * report but flow reports. Claiming it again, or any core work, ends this. Reads no other unit.
 */
function flowFinished(state: UnitState): boolean {
  if (state.claim || state.stage !== 'define' || state.commits.length > 0) return false;
  if (state.timers.some((t) => t.stage !== 'define')) return false;
  const reports = Object.entries(state.reports ?? {}).filter(([, list]) => list.length > 0);
  if (reports.length === 0 || reports.some(([stage]) => !FINISHING_FLOWS.includes(stage))) return false;
  return reports.every(([, list]) => list.at(-1)!.outcome === 'done');
}

/** Done as the board and the dependency rule see it: reached wrap_up done, or a released, finished flow unit (R64). */
function isFinished(state: UnitState): boolean {
  return isDone(state) || flowFinished(state);
}

/** Mirrors every blocked branch of routeNext, without needing a run mode (R7, R22). */
function stuck(state: UnitState): boolean {
  const current = stageReports(state, state.stage);
  const latest = current.at(-1);
  // With questions it waits on the owner (awaiting_answer), and once they are answered routeNext proceeds (R44).
  if (latest?.outcome === 'blocked') return latest.questions.length === 0;
  if (latest?.outcome === 'failed') {
    const failures = current.filter((r) => r.outcome === 'failed').length;
    const cap = state.stage === 'build' ? MAX_BUILD_FAILURES : MAX_OTHER_FAILURES;
    if (failures > cap) return true;
  }
  const isReview = state.stage === 'review';
  const verdict = (isReview ? latest?.verdict : undefined) ?? state.reviews?.[state.cycle];
  if (isReview && latest?.outcome === 'done' && !verdict) return true;
  return verdict !== undefined && verdict !== 'ship' && state.cycle >= MAX_REVIEW_CYCLES;
}

/**
 * A dependency counts as done only when its own derived status is done. That is rule 1 alone (stage, reports, claim),
 * which reads no other unit, so resolution never recurses and dependency cycles cannot loop: both units stay blocked.
 */
function dependsOnUnfinished(state: UnitState, others: Map<string, UnitState>): boolean {
  return (state.depends ?? []).some((id) => {
    const dep = others.get(id);
    return !dep || id === state.id || !isFinished(dep);
  });
}

/** The derived board status, first match wins (§7.4). */
export function deriveStatus(state: UnitState, others: Map<string, UnitState>, now: Date, staleMinutes: number): UnitStatus {
  if (isFinished(state)) return 'done';
  if (state.awaiting_answer) return 'waiting_on_human';
  if (dependsOnUnfinished(state, others) || stuck(state)) return 'blocked';
  if (state.claim) return isStale(state, now, staleMinutes) ? 'stale' : 'in_progress';
  return 'ready';
}
