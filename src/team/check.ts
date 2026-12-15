import { createHash } from 'node:crypto';
import { OVERLAP_THRESHOLD, jaccard } from '../conductor/cluster.js';
import { openQuestions } from '../conductor/questions.js';
import { MAX_ID } from '../store/local.js';
import type { UnitState } from '../store/state.js';
import { idText, safeText } from '../text/safe.js';
import { claimIdleMinutes, claimRelation, deriveStatus, isStale, type UnitStatus } from './claims.js';
import type { Actor } from './identity.js';

export { idText, safeText };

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
  /** Every unit id the warning is about (sanitized). The token covers all of them; shownWarnings caps them. */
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

/** Codes that only inform (R63): shown with a success, never asked about, never in a token. */
const INFORMATIONAL: readonly WarningCode[] = ['multiple_claims'];

/** Whether a warning is one to ask the user about before going on. */
export const asksUser = (w: StartWarning): boolean => !INFORMATIONAL.includes(w.code);

/** Most items one list in a message shows. */
const MAX_ITEMS = 5;
const MAX_MESSAGE = 500;
const MAX_PATH = 80;
/** Most files named for one overlapping unit, so that one unit always fits in a message. */
const MAX_PATHS = 3;
/** Most unit ids one response lists. */
export const MAX_LISTED = 20;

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
export function holderName(claim: Pick<NonNullable<UnitState['claim']>, 'name' | 'email'>): string {
  return safeText(claim.name) || safeText(claim.email.split('@')[0] ?? '') || 'someone';
}

/** Holder names that two or more people (emails) go by among these units' claims and creators. */
export function sharedNames(states: Iterable<UnitState>): Set<string> {
  const emails = new Map<string, Set<string>>();
  const add = (name: string, email: string): void => {
    const set = emails.get(name) ?? new Set<string>();
    set.add(email.toLowerCase());
    emails.set(name, set);
  };
  for (const s of states) {
    if (s.claim) add(holderName(s.claim), s.claim.email);
    if (s.created_by) add(holderName(s.created_by), s.created_by.email);
  }
  return new Set([...emails].filter(([, set]) => set.size > 1).map(([name]) => name));
}

/** Who holds a claim, as status and list show it: the name, plus the email's local part when the name is shared. */
export function holderLabel(claim: Pick<NonNullable<UnitState['claim']>, 'name' | 'email'>, shared: Set<string>): string {
  const name = holderName(claim);
  return shared.has(name) ? `${name} (${safeText(claim.email.split('@')[0] ?? '')})` : name;
}

const shortAgent = (agent: string): string => safeText(agent).slice(0, 8) || 'unknown';

const claimId = (claim: NonNullable<UnitState['claim']>): string => claim.id ?? `${claim.email}|${claim.agent}|${claim.at}`;

/** `a, b and c`; past `shown` items, `a, b and 7 more`. */
export function list(items: string[], shown = MAX_ITEMS): string {
  if (items.length > shown) return `${items.slice(0, shown).join(', ')} and ${items.length - shown} more`;
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

/** A sentence around a list, showing fewer items until it fits. Every part is capped, so one item always fits. */
function sentence(items: string[], write: (listed: string) => string): string {
  let shown = MAX_ITEMS;
  while (shown > 1 && write(list(items, shown)).length > MAX_MESSAGE) shown--;
  return write(list(items, shown));
}

/** Warnings as a response carries them: each unit list capped. The token is computed over the full ones. */
export function shownWarnings(warnings: StartWarning[]): StartWarning[] {
  return warnings.map((w) => ({ ...w, units: w.units.slice(0, MAX_LISTED).map((id) => id.slice(0, MAX_ID)) }));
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
        units: [idText(id)],
        claim: claimId(claim),
      }];
    case 'other_stale':
      return [{
        code: 'stale_claim',
        message: `${unit} has a stale claim by ${who} (agent ${agent}, last active ${ago(claimIdleMinutes(state, now))}). You can take it over after confirming.`,
        units: [idText(id)],
        claim: claimId(claim),
      }];
    case 'mine_parallel':
      return [{
        code: 'same_person_parallel',
        message: `${unit} is also held by another of your sessions (agent ${agent}, active ${ago(claimIdleMinutes(state, now, true))}).`,
        units: [idText(id)],
        claim: claimId(claim),
      }];
    default:
      return [];
  }
}

function dependencyWarning(id: string, view: TeamView, now: Date, staleMinutes: number): StartWarning[] {
  return unfinishedDependencies(id, view.units.get(id)?.depends ?? [], view, now, staleMinutes);
}

/** The dependencies a `unit depend` call adds: listed now and not recorded yet (R62). Repeats count once. */
export function addedDependencies(on: readonly string[], recorded: readonly string[]): string[] {
  return [...new Set(on)].filter((id) => !recorded.includes(id));
}

/** The depends_unfinished warning for `id` waiting on `deps`: every one not done, or none when all are. */
export function unfinishedDependencies(id: string, deps: readonly string[], view: TeamView, now: Date, staleMinutes: number): StartWarning[] {
  const open: Array<{ id: string; text: string }> = [];
  for (const dep of deps) {
    const other = dep === id ? undefined : view.units.get(dep);
    const status = other ? deriveStatus(other, view.units, now, staleMinutes) : null;
    if (status === 'done') continue;
    const how = status ? `is ${STATUS_WORDS[status]}` : view.unreadable?.has(dep) ? 'cannot be read' : 'has not been started';
    open.push({ id: idText(dep), text: `${safeText(dep)}, which ${how}` });
  }
  if (open.length === 0) return [];
  return [{
    code: 'depends_unfinished',
    message: sentence(open.map((o) => o.text), (listed) => `${safeText(id)} waits on ${listed}.`),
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
    return `${safeText(h.id)} (${list(h.shared.map((f) => safeText(f, MAX_PATH)), MAX_PATHS)})`;
  });
  return [{
    code: 'file_overlap',
    message: sentence(parts, (listed) => `${safeText(id)} may touch files that ${listed} also touch.`),
    units: hits.map((h) => idText(h.id)),
  }];
}

function multipleClaimsWarning(id: string, actor: Actor, view: TeamView, now: Date, staleMinutes: number): StartWarning[] {
  const held: string[] = [];
  for (const [otherId, other] of view.units) {
    const claim = other.claim;
    if (otherId === id || !claim || claim.email !== actor.email || claim.agent !== actor.agent) continue;
    if (isStale(other, now, staleMinutes) || deriveStatus(other, view.units, now, staleMinutes) === 'done') continue;
    held.push(idText(otherId));
  }
  if (held.length === 0) return [];
  held.sort();
  return [{
    code: 'multiple_claims',
    message: sentence(held.map((h) => safeText(h)), (listed) => `This agent already holds ${listed}. Starting ${safeText(id)} means juggling ${held.length + 1} units.`),
    units: held,
  }];
}

function waitingOnYouWarning(actor: Actor, view: TeamView, now: Date, staleMinutes: number): StartWarning[] {
  const waiting: Array<{ id: string; n: number }> = [];
  for (const [otherId, other] of view.units) {
    if (other.claim?.email !== actor.email || !other.awaiting_answer) continue;
    if (deriveStatus(other, view.units, now, staleMinutes) === 'done') continue;
    waiting.push({ id: idText(otherId), n: Math.max(1, openQuestions(other).length) });
  }
  if (waiting.length === 0) return [];
  waiting.sort((a, b) => a.id.localeCompare(b.id));
  const total = waiting.reduce((sum, w) => sum + w.n, 0);
  return [{
    code: 'waiting_on_you',
    message: sentence(waiting.map((w) => safeText(w.id)), (listed) => `${total} open question${total === 1 ? ' is' : 's are'} waiting on you in ${listed}.`),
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
 * A short token for "I saw these warnings and want to go on": sha256 over the unit, the actor's email and agent,
 * and the sorted code:unit and code:claim pairs of the full warnings that ask (informational ones are left out,
 * R63). Stable across warning order and idle time; it stops matching for another actor, another warning set, or
 * when a different holder takes the claim.
 */
export function ackToken(unitId: string, actor: Pick<Actor, 'email' | 'agent'>, warnings: StartWarning[]): string {
  const pairs = warnings.filter(asksUser).flatMap((w) => [
    [w.code],
    ...w.units.map((unit) => [w.code, 'unit', unit]),
    ...(w.claim ? [[w.code, 'claim', w.claim]] : []),
  ]);
  const canonical = JSON.stringify([unitId, actor.email, actor.agent, pairs.map((pair) => JSON.stringify(pair)).sort()]);
  return createHash('sha256').update(canonical).digest('hex').slice(0, 12);
}
