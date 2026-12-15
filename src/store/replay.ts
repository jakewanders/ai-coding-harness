import { REPORT_FLOWS, markAnswered, openQuestions } from '../conductor/questions.js';
import { EVENT_DATA_SCHEMAS, EVENT_TYPES, EVENT_SCHEMA, isOwnDocFile, type EventData, type EventType, type HarnessEvent } from './events.js';
import type { LedgerEntry } from './ledger.js';
import { own } from './own.js';
import { createState, type UnitState } from './state.js';
import { applyTransition } from './transition.js';

export interface Skipped { id: string; reason: string }
export interface ReplayResult { state: UnitState | null; skipped: Skipped[] }

const LEDGER_TYPES: readonly string[] = ['ledger.added', 'ledger.updated'];

/** Validate the envelope, type and data. Returns a deep copy of the event, or a skip reason. */
function validate(ev: HarnessEvent): { ev: HarnessEvent } | { reason: string } {
  if ((ev.schema as number) !== EVENT_SCHEMA) return { reason: `unsupported schema ${String(ev.schema)}` };
  if (!(EVENT_TYPES as readonly string[]).includes(ev.type)) return { reason: `unknown type ${String(ev.type)}` };
  const parsed = EVENT_DATA_SCHEMAS[ev.type].safeParse(ev.data);
  if (!parsed.success) return { reason: `malformed ${ev.type} data` };
  // structuredClone also detaches z.unknown() fields (evidence payload), which zod passes through by reference.
  return { ev: { ...ev, data: structuredClone(parsed.data) } };
}

function data<T extends EventType>(ev: HarnessEvent): EventData<T> {
  return ev.data as EventData<T>;
}

function closeTimers(state: UnitState, at: string): UnitState {
  return { ...state, timers: state.timers.map((t) => (t.ended_at === null ? { ...t, ended_at: at } : t)) };
}

function touchActivity(state: UnitState, ev: HarnessEvent): UnitState {
  const rest = (state.last_activity ?? []).filter((a) => !(a.email === ev.actor.email && a.agent === ev.actor.agent));
  return { ...state, last_activity: [...rest, { email: ev.actor.email, agent: ev.actor.agent, at: ev.at }] };
}

function claimFrom(ev: HarnessEvent, acknowledged: string[], takeoverOf: string | null): NonNullable<UnitState['claim']> {
  return { id: ev.id, email: ev.actor.email, name: ev.actor.name, agent: ev.actor.agent, at: ev.at, acknowledged, takeover_of: takeoverOf };
}

/** True when the event's actor is the claim holder: the same person and the same session. */
function byHolder(claim: NonNullable<UnitState['claim']>, ev: HarnessEvent): boolean {
  return claim.email === ev.actor.email && claim.agent === ev.actor.agent;
}

/**
 * claim.taken is a compare-and-swap (§7.4): it applies to an unclaimed unit, or when it names the claim it replaces.
 * The holder claiming again only adds acknowledged codes. Anything else lost a race: valid history, no change.
 */
function takeClaim(state: UnitState, ev: HarnessEvent): UnitState {
  const { acknowledged, takeover_of } = data<'claim.taken'>(ev);
  const held = state.claim;
  if (held && byHolder(held, ev)) {
    return { ...state, claim: { ...held, acknowledged: [...new Set([...held.acknowledged, ...acknowledged])] } };
  }
  if (held && takeover_of !== held.id) return state;
  return { ...state, claim: claimFrom(ev, acknowledged, takeover_of) };
}

/** Reduce one event onto the state. Returns null (with a reason) when the event cannot apply. */
function step(state: UnitState, ev: HarnessEvent): UnitState | string {
  switch (ev.type) {
    case 'unit.created':
      // A duplicate create is a claim attempt on an existing unit; the creation fields stay the first one's (§7.2).
      return state.claim ? state : { ...state, claim: claimFrom(ev, [], null) };
    case 'claim.taken':
      return takeClaim(state, ev);
    case 'claim.released':
      return state.claim && byHolder(state.claim, ev) ? { ...state, claim: null } : state;
    case 'activity':
      return state;
    case 'stage.advanced': {
      const next = applyTransition(state, data<'stage.advanced'>(ev).to, ev.at).state;
      return { ...next, awaiting_answer: openQuestions(next).length > 0 };
    }
    case 'report.recorded': {
      const { report } = data<'report.recorded'>(ev);
      const reports = { ...(state.reports ?? {}), [report.stage]: [...(own(state.reports, report.stage) ?? []), report] };
      const next: UnitState = { ...state, reports };
      // A flow's report stands beside the core stages (R39); a report for some other stage waits on nobody.
      const beside = report.stage === state.stage || REPORT_FLOWS.includes(report.stage);
      next.awaiting_answer = openQuestions(next, beside ? undefined : REPORT_FLOWS).length > 0;
      if (report.verdict && report.stage === 'review') next.reviews = { ...(state.reviews ?? {}), [report.cycle]: report.verdict };
      return next;
    }
    case 'evidence.recorded':
      return { ...state, evidence: [...state.evidence, data<'evidence.recorded'>(ev).record] };
    case 'review.verdict': {
      const d = data<'review.verdict'>(ev);
      return { ...state, reviews: { ...(state.reviews ?? {}), [d.cycle]: d.verdict } };
    }
    case 'run.recorded':
      return { ...state, runs: [...state.runs, data<'run.recorded'>(ev).run] };
    case 'commit.recorded':
      return { ...state, commits: [...state.commits, data<'commit.recorded'>(ev).commit] };
    case 'pr.recorded':
      return { ...closeTimers(state, ev.at), pr: data<'pr.recorded'>(ev).pr };
    case 'pr.threads':
      if (!state.pr) return 'no pr recorded';
      return { ...state, pr: { ...state.pr, threads: data<'pr.threads'>(ev).threads } };
    case 'answers.recorded': {
      const { answers } = data<'answers.recorded'>(ev);
      const next: UnitState = { ...state, answers: { ...state.answers, ...answers } };
      const reports = markAnswered(state, answers);
      if (reports) next.reports = reports;
      return { ...next, awaiting_answer: openQuestions(next).length > 0 };
    }
    case 'depends.set':
      return { ...state, depends: [...data<'depends.set'>(ev).on] };
    case 'doc.written': {
      const d = data<'doc.written'>(ev);
      if (ev.repo !== state.repo || ev.unit !== state.id || !isOwnDocFile(state.repo, state.id, d.name, d.file)) {
        return `doc ${d.name} points outside this unit's docs`;
      }
      return { ...state, docs: { ...(state.docs ?? {}), [d.name]: d.file } };
    }
    case 'field.set': {
      const d = data<'field.set'>(ev);
      return { ...state, [d.field]: d.value } as UnitState;
    }
    case 'history.note':
      return { ...state, history: [...(state.history ?? []), `${ev.at} ${data<'history.note'>(ev).text}`] };
    default:
      return `ledger event in unit stream`;
  }
}

/** Apply one event of the stream. Returns a skip reason when it cannot apply. */
function applyEvent(state: UnitState | null, raw: HarnessEvent): UnitState | string {
  const v = validate(raw);
  if ('reason' in v) return v.reason;
  const ev = v.ev;
  if (LEDGER_TYPES.includes(ev.type)) return 'ledger event in unit stream';
  let next: UnitState | string;
  if (state === null) {
    if (ev.type !== 'unit.created') return 'before unit.created';
    const d = data<'unit.created'>(ev);
    const created = createState(
      { id: ev.unit ?? '', repo: ev.repo, tracked: d.tracked, source: d.source, mode: d.mode, base_branch: d.base_branch },
      () => new Date(ev.at),
    );
    next = {
      ...created,
      kind: d.kind,
      claim: claimFrom(ev, [], null),
      depends: [],
      awaiting_answer: false,
      last_activity: [],
      history: [],
      docs: {},
      created_by: { email: ev.actor.email, name: ev.actor.name },
      timers: [{ stage: 'define', started_at: ev.at, ended_at: null, idle_gaps_ms: 0 }],
    };
  } else {
    next = step(state, ev);
    if (typeof next === 'string') return next;
  }
  return { ...touchActivity(next, ev), updated_at: ev.at };
}

/**
 * Rebuild a unit's state from its events, in the order given. Pure: no clock, no I/O. An event that throws is
 * skipped like any other bad event; what came before it and what follows still apply. With `stream` (the namespace
 * and unit of the path the events were read from), an event that names any other is skipped (R69), so a forged
 * stream can't claim another namespace's unit and its docs.
 */
export function replayUnit(events: HarnessEvent[], stream?: { repo: string; unit: string }): ReplayResult {
  const skipped: Skipped[] = [];
  let state: UnitState | null = null;
  // The batches (one actor and session, one instant: one commit) of duplicate creates. Their source.md never re-pins
  // the source: it is pinned at creation, by the first create (§7.2). A later pin, in a batch of its own, still does.
  const duplicateCreates = new Set<string>();
  const batch = (ev: HarnessEvent): string => JSON.stringify([ev.at, ev.actor?.email, ev.actor?.agent]);
  for (const raw of events) {
    let next: UnitState | string;
    try {
      if (state !== null && raw.type === 'unit.created') duplicateCreates.add(batch(raw));
      if (state !== null && raw.type === 'doc.written' && duplicateCreates.has(batch(raw)) && (raw.data as { name?: unknown } | null)?.name === 'source.md') {
        continue; // valid history that lost, like the duplicate create itself: no change, not a skip
      }
      next = stream && (raw.repo !== stream.repo || raw.unit !== stream.unit)
        ? 'names another namespace or unit than the stream it was read from'
        : applyEvent(state, raw);
    } catch (e) {
      next = `could not be applied: ${(e as Error).message}`;
    }
    if (typeof next === 'string') skipped.push({ id: raw.id, reason: next });
    else state = next;
  }
  return { state, skipped };
}

/** Rebuild a ledger entry from its events; null when there is no ledger.added. */
export function replayLedger(events: HarnessEvent[]): LedgerEntry | null {
  let entry = null as LedgerEntry | null;
  for (const ev of events) {
    if ((ev.schema as number) !== EVENT_SCHEMA) continue;
    if (ev.type === 'ledger.added') {
      const parsed = EVENT_DATA_SCHEMAS['ledger.added'].safeParse(ev.data);
      if (parsed.success && entry === null) entry = { ...parsed.data.entry };
    } else if (ev.type === 'ledger.updated' && entry) {
      const parsed = EVENT_DATA_SCHEMAS['ledger.updated'].safeParse(ev.data);
      if (!parsed.success) continue;
      const { notes, ...rest } = parsed.data.patch;
      entry = { ...entry, ...rest };
      if (notes) entry.notes = [...(entry.notes ?? []), ...notes];
    }
  }
  return entry;
}
