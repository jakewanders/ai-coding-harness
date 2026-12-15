import { createHash } from 'node:crypto';
import { OVERLAP_THRESHOLD, jaccard } from '../conductor/cluster.js';
import { UNSAFE_CHARS } from '../store/local.js';
import type { UnitState } from '../store/state.js';
import { claimIdleMinutes, claimRelation, deriveStatus, isStale, type UnitStatus } from './claims.js';
import type { Actor } from './identity.js';

export type WarningCode =
  | 'claimed_by_other'
  | 'stale_claim'
  | 'same_person_parallel'
  | 'depends_unfinished'
  | 'file_overlap'
  | 'multiple_claims'
  | 'waiting_on_you';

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
  files: Map<string, { predicted: string[]; committed: string[] }>;
  /** Units with committed events but no state to replay from them. Never free and never creatable. */
  unreadable?: Set<string>;
}

const MAX_TEXT = 60;
const UNSAFE_ALL = new RegExp(UNSAFE_CHARS.source, 'gu');

/** Text that came from a teammate's event: control characters removed, whitespace collapsed, length capped. */
export function safeText(raw: string, max = MAX_TEXT): string {
  const clean = raw.replace(UNSAFE_ALL, ' ').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/** An id for an instruction or a response: unsafe characters replaced, never shortened or respaced (ids are bounded). */
export function idText(id: string): string {
  return id.replace(UNSAFE_ALL, ' ');
}

const STATUS_WORDS: Record<UnitStatus, string> = {
  ready: 'ready',
  in_progress: 'in progress',
  waiting_on_human: 'waiting on its owner',
  blocked: 'blocked',
  stale: 'stale',
  done: 'done',
};

function ago(mins: number): string {
  if (!Number.isFinite(mins)) return 'for an unknown time';
  if (mins < 1) return 'just now';
  if (mins < 60) return `${Math.floor(mins)} min ago`;
  const h = Math.floor(mins / 60);
  return h < 48 ? `${h} h ago` : `${Math.floor(h / 24)} d ago`;
}

/** The holder's name, safe to show in messages. */
export function holderName(claim: NonNullable<UnitState['claim']>): string {
  return safeText(claim.name) || safeText(claim.email.split('@')[0] ?? '') || 'someone';
}

const shortAgent = (agent: string): string => safeText(agent).slice(0, 8) || 'unknown';

const claimId = (claim: NonNullable<UnitState['claim']>): string => claim.id ?? `${claim.email}|${claim.agent}|${claim.at}`;

function list(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

/** The warnings about who holds this unit's claim, from this actor's side. Never warns a holder about their own claim. */
function claimWarnings(id: string, actor: Actor, view: TeamView, now: Date, staleMinutes: number): StartWarning[] {
  const state = view.units.get(id);
  const claim = state?.claim;
  if (!state || !claim) return [];
  const unit = safeText(id);
  const who = holderName(claim);
  const agent = shortAgent(claim.agent);
  switch (claimRelation(state, actor, now, staleMinutes)) {
    case 'other_active':
      return [{
        code: 'claimed_by_other',
        message: `${unit} is claimed by ${who} (agent ${agent}, active ${ago(claimIdleMinutes(state, now))}).`,
        units: [unit],
        claim: claimId(claim),
      }];
    case 'other_stale':
      return [{
        code: 'stale_claim',
        message: `${unit} has a stale claim by ${who} (agent ${agent}, last active ${ago(claimIdleMinutes(state, now))}). You can take it over after confirming.`,
        units: [unit],
        claim: claimId(claim),
      }];
    case 'mine_parallel':
      return [{
        code: 'same_person_parallel',
        message: `${unit} is also held by another of your sessions (agent ${agent}, active ${ago(claimIdleMinutes(state, now, true))}).`,
        units: [unit],
        claim: claimId(claim),
      }];
    default:
      return [];
  }
}

function dependencyWarning(id: string, view: TeamView, now: Date, staleMinutes: number): StartWarning[] {
  const state = view.units.get(id);
  const open: Array<{ id: string; text: string }> = [];
  for (const dep of state?.depends ?? []) {
    const other = dep === id ? undefined : view.units.get(dep);
    const status = other ? deriveStatus(other, view.units, now, staleMinutes) : null;
    if (status === 'done') continue;
    open.push({ id: safeText(dep), text: `${safeText(dep)}, which ${status ? `is ${STATUS_WORDS[status]}` : 'has not been started'}` });
  }
  if (open.length === 0) return [];
  return [{
    code: 'depends_unfinished',
    message: `${safeText(id)} waits on ${list(open.map((o) => o.text))}.`,
    units: open.map((o) => o.id),
  }];
}

function fileOverlapWarning(id: string, view: TeamView, now: Date, staleMinutes: number): StartWarning[] {
  const mine = view.files.get(id)?.predicted ?? [];
  if (mine.length === 0) return [];
  const hits: Array<{ id: string; shared: string[] }> = [];
  for (const [otherId, other] of view.units) {
    if (otherId === id) continue;
    if (!other.claim && other.commits.length === 0) continue;
    if (deriveStatus(other, view.units, now, staleMinutes) === 'done') continue;
    const theirs = view.files.get(otherId) ?? { predicted: [], committed: [] };
    const touched = new Set([...theirs.predicted, ...theirs.committed]);
    const shared = mine.filter((f) => touched.has(f));
    const overlaps = jaccard(mine, theirs.predicted) >= OVERLAP_THRESHOLD || mine.some((f) => theirs.committed.includes(f));
    if (overlaps && shared.length > 0) hits.push({ id: otherId, shared });
  }
  if (hits.length === 0) return [];
  hits.sort((a, b) => a.id.localeCompare(b.id));
  const parts = hits.map((h) => {
    const shown = h.shared.slice(0, 3).map((f) => safeText(f, 80));
    return `${safeText(h.id)} (${shown.join(', ')}${h.shared.length > 3 ? ', and more' : ''})`;
  });
  return [{
    code: 'file_overlap',
    message: `${safeText(id)} may touch files that ${list(parts)} also touch.`,
    units: hits.map((h) => safeText(h.id)),
  }];
}

function multipleClaimsWarning(id: string, actor: Actor, view: TeamView, now: Date, staleMinutes: number): StartWarning[] {
  const held: string[] = [];
  for (const [otherId, other] of view.units) {
    const claim = other.claim;
    if (otherId === id || !claim || claim.email !== actor.email || claim.agent !== actor.agent) continue;
    if (isStale(other, now, staleMinutes) || deriveStatus(other, view.units, now, staleMinutes) === 'done') continue;
    held.push(safeText(otherId));
  }
  if (held.length === 0) return [];
  held.sort();
  return [{
    code: 'multiple_claims',
    message: `This agent already holds ${list(held)}. Starting ${safeText(id)} means juggling ${held.length + 1} units.`,
    units: held,
  }];
}

function openQuestions(state: UnitState): number {
  const latest = (state.reports?.[state.stage] ?? []).at(-1);
  return Math.max(1, latest?.outcome === 'blocked' ? latest.questions.length : 1);
}

function waitingOnYouWarning(actor: Actor, view: TeamView, now: Date, staleMinutes: number): StartWarning[] {
  const waiting: Array<{ id: string; n: number }> = [];
  for (const [otherId, other] of view.units) {
    if (other.claim?.email !== actor.email || !other.awaiting_answer) continue;
    if (deriveStatus(other, view.units, now, staleMinutes) === 'done') continue;
    waiting.push({ id: safeText(otherId), n: openQuestions(other) });
  }
  if (waiting.length === 0) return [];
  waiting.sort((a, b) => a.id.localeCompare(b.id));
  const total = waiting.reduce((sum, w) => sum + w.n, 0);
  return [{
    code: 'waiting_on_you',
    message: `${total} open question${total === 1 ? ' is' : 's are'} waiting on you in ${list(waiting.map((w) => w.id))}.`,
    units: waiting.map((w) => w.id),
  }];
}

/**
 * Every warning that applies to starting or claiming `unitId` as `actor` (§7.5). Pure: reads only `view`.
 * The unit may be absent from the view (a new id): the checks about the actor's other units still apply.
 * A holder is never warned about their own claim; callers decide whether to skip the check for a holder.
 */
export function checkStart(unitId: string, actor: Actor, view: TeamView, now: Date, staleMinutes: number): StartWarning[] {
  return [
    ...claimWarnings(unitId, actor, view, now, staleMinutes),
    ...dependencyWarning(unitId, view, now, staleMinutes),
    ...fileOverlapWarning(unitId, view, now, staleMinutes),
    ...multipleClaimsWarning(unitId, actor, view, now, staleMinutes),
    ...waitingOnYouWarning(actor, view, now, staleMinutes),
  ];
}

/**
 * The warnings worth stopping an edit, write or commit for (§7.5): the unit is now held by someone else, or by
 * your other active session. Nothing for an unclaimed unit; dependencies and overlap were accepted at claim time.
 */
export function editTimeWarnings(unitId: string, actor: Actor, view: TeamView, now: Date, staleMinutes: number): StartWarning[] {
  return claimWarnings(unitId, actor, view, now, staleMinutes);
}

/**
 * A short token for "I saw these warnings and want to go on": sha256 over the unit, the sorted codes, the sorted
 * units and, for claim warnings, the sorted claim ids. Stable across warning order and idle time; it stops
 * matching when a different holder takes the claim.
 */
export function ackToken(unitId: string, warnings: StartWarning[]): string {
  const sorted = (xs: string[]): string[] => [...xs].sort();
  const canonical = JSON.stringify([
    unitId,
    sorted(warnings.map((w) => w.code)),
    sorted(warnings.flatMap((w) => w.units)),
    sorted(warnings.flatMap((w) => (w.claim ? [w.claim] : []))),
  ]);
  return createHash('sha256').update(canonical).digest('hex').slice(0, 12);
}
