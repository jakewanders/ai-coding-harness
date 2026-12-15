import { describe, expect, it, vi } from 'vitest';
import { EVENT_SCHEMA, newEventId, type EventType, type HarnessEvent } from '../../src/store/events.js';
import { replayLedger, replayUnit } from '../../src/store/replay.js';
import { UnitStateSchema } from '../../src/store/schema.js';
import type { Actor } from '../../src/team/identity.js';

const NS = 'github.com/acme/app';
const ada: Actor = { email: 'ada@example.com', name: 'Ada', agent: 's1', machine: 'm1' };
const bob: Actor = { email: 'bob@example.com', name: 'Bob', agent: 's2', machine: 'm2' };

let n = 0;
function ev(type: EventType, data: unknown, opts: { actor?: Actor; at?: string; unit?: string | null; ledger?: string } = {}): HarnessEvent {
  const at = opts.at ?? new Date(Date.UTC(2026, 11, 14, 10, 0, n++)).toISOString();
  const actor = opts.actor ?? ada;
  const e: HarnessEvent = {
    schema: EVENT_SCHEMA, id: newEventId(new Date(at), actor, () => String(1000 + n).slice(-4).replace(/\D/g, 'a')),
    repo: NS, unit: opts.unit === undefined ? 'U-1' : opts.unit, type, at, actor, data,
  };
  if (opts.ledger) e.ledger = opts.ledger;
  return e;
}

const created = (o: Parameters<typeof ev>[2] = {}): HarnessEvent =>
  ev('unit.created', { source: { kind: 'text', ref: null, pinned: false }, mode: 'standard', base_branch: 'main', tracked: true, kind: 'feature' }, o);
const adv = (to: string, o: Parameters<typeof ev>[2] = {}): HarnessEvent => ev('stage.advanced', { to }, o);
const report = (stage: string, cycle: number, verdict?: string): HarnessEvent =>
  ev('report.recorded', { report: { stage, cycle, outcome: 'done', summary: 's', questions: [], artifacts: {}, at: '2026-12-14T10:00:00.000Z', ...(verdict ? { verdict } : {}) } });
const prRec = (): HarnessEvent =>
  ev('pr.recorded', { pr: { url: 'u', number: 1, base: 'main', head: 'h', opened_at: '2026-12-14T11:00:00.000Z', threads: [] } });

describe('replayUnit', () => {
  it('created then advanced twice yields stage review and cycle per applyTransition', () => {
    const { state, skipped } = replayUnit([created(), adv('build'), adv('review')]);
    expect(skipped).toEqual([]);
    expect(state?.stage).toBe('review');
    expect(state?.cycle).toBe(0);
    expect(state?.kind).toBe('feature');
    expect(state?.worktree).toBeNull();
    expect(state?.created_by).toEqual({ email: 'ada@example.com', name: 'Ada' });
    expect(replayUnit([created(), adv('review'), adv('build'), adv('review')]).state?.cycle).toBe(1);
    expect(UnitStateSchema.safeParse(state).success).toBe(true);
  });

  it('second unit.created claims only an unclaimed unit and never changes the creation fields', () => {
    const first = created();
    const again = ev('unit.created', { source: { kind: 'ticket', ref: 'U-1', pinned: true }, mode: 'sketch', base_branch: 'dev', tracked: false, kind: 'bug' }, { actor: bob });
    expect(replayUnit([first, again]).state?.claim).toMatchObject({ id: first.id, email: 'ada@example.com', agent: 's1' });
    const { state } = replayUnit([first, ev('claim.released', { reason: 'manual' }), again]);
    expect(state?.claim).toMatchObject({ id: again.id, email: 'bob@example.com', name: 'Bob', agent: 's2', acknowledged: [], takeover_of: null });
    expect(state?.created_by?.email).toBe('ada@example.com');
    expect(state).toMatchObject({ stage: 'define', mode: 'standard', kind: 'feature', source: { kind: 'text', ref: null, pinned: false } });
  });

  it('claim.taken and claim.released set and clear claim', () => {
    const first = created();
    const taken = ev('claim.taken', { acknowledged: ['x'], takeover_of: first.id }, { actor: bob });
    expect(replayUnit([first, taken]).state?.claim).toMatchObject({ email: 'bob@example.com', acknowledged: ['x'], takeover_of: first.id, at: taken.at });
    expect(replayUnit([first, taken, ev('claim.released', { reason: 'manual' }, { actor: bob })]).state?.claim).toBeNull();
  });

  it('report with verdict sets reviews[cycle]', () => {
    const { state } = replayUnit([created(), report('review', 2, 'ship'), report('build', 3, 'ship')]);
    expect(state?.reviews).toEqual({ 2: 'ship' });
    expect(state?.reports?.review).toHaveLength(1);
    expect(state?.reports?.build).toHaveLength(1);
  });

  it('timers are rebuilt from stage events', () => {
    const a = adv('build', { at: '2026-12-14T10:05:00.000Z' });
    const b = adv('review', { at: '2026-12-14T10:10:00.000Z' });
    const { state } = replayUnit([created({ at: '2026-12-14T10:00:00.000Z' }), a, b]);
    expect(state?.timers).toEqual([
      { stage: 'define', started_at: '2026-12-14T10:00:00.000Z', ended_at: a.at, idle_gaps_ms: 0 },
      { stage: 'build', started_at: a.at, ended_at: b.at, idle_gaps_ms: 0 },
      { stage: 'review', started_at: b.at, ended_at: null, idle_gaps_ms: 0 },
    ]);
    const closed = replayUnit([created(), a, b, prRec()]).state;
    expect(closed?.timers.every((t) => t.ended_at !== null)).toBe(true);
    expect(closed?.pr?.number).toBe(1);
  });

  it('skips malformed and future-schema events', () => {
    const future = { ...adv('build'), schema: 2 } as unknown as HarnessEvent;
    const bad = ev('stage.advanced', { to: 'nowhere' });
    const { state, skipped } = replayUnit([created(), future, bad, adv('build')]);
    expect(state?.stage).toBe('build');
    expect(skipped).toHaveLength(2);
    expect(skipped.map((s) => s.id)).toEqual([future.id, bad.id]);
  });

  it('skips unknown types', () => {
    const odd = { ...adv('build'), type: 'mystery' } as unknown as HarnessEvent;
    expect(replayUnit([created(), odd]).skipped).toHaveLength(1);
  });

  it('pr.threads without a pr is skipped', () => {
    const t = ev('pr.threads', { threads: [] });
    const { state, skipped } = replayUnit([created(), t]);
    expect(skipped).toEqual([{ id: t.id, reason: 'no pr recorded' }]);
    expect(state?.pr).toBeNull();
    const th = ev('pr.threads', { threads: [{ id: 't', author: 'a', body: 'b', resolved: false }] });
    expect(replayUnit([created(), prRec(), th]).state?.pr?.threads).toHaveLength(1);
  });

  it('events before unit.created are skipped', () => {
    const early = adv('build');
    const { state, skipped } = replayUnit([early, created()]);
    expect(skipped).toEqual([{ id: early.id, reason: 'before unit.created' }]);
    expect(state?.stage).toBe('define');
    expect(replayUnit([early]).state).toBeNull();
  });

  it('ledger events in a unit stream are skipped', () => {
    const l = ev('ledger.updated', { patch: { status: 'closed' } }, { unit: null, ledger: 'L-ABC123' });
    expect(replayUnit([created(), l]).skipped).toHaveLength(1);
  });

  it('applies field, answers, depends, run, commit, evidence, doc and history events', () => {
    const { state } = replayUnit([
      created(),
      ev('field.set', { field: 'branch', value: 'feat/x' }),
      ev('field.set', { field: 'mode', value: 'fast' }),
      ev('answers.recorded', { answers: { a: '1' } }),
      ev('answers.recorded', { answers: { b: '2' } }),
      ev('depends.set', { on: ['U-0'] }),
      ev('depends.set', { on: ['U-2'] }),
      ev('run.recorded', { run: { id: 'r', command: 'c', exit: 0, summary: 's', log: 'l', started_at: 'a', ended_at: 'b' } }),
      ev('commit.recorded', { commit: { sha: 'abc', message: 'm', at: 'a', cycle: 0 } }),
      ev('evidence.recorded', { record: { kind: 'self_critique', cycle: 0, recorded_at: 'a', payload: {} } }),
      ev('doc.written', { name: 'plan', file: `${NS}/units/U-1/docs/plan/old.md` }),
      ev('doc.written', { name: 'plan', file: `${NS}/units/U-1/docs/plan/new.md` }),
      ev('history.note', { text: 'hello' }, { at: '2026-12-14T12:00:00.000Z' }),
    ]);
    expect(state).toMatchObject({ branch: 'feat/x', mode: 'fast', answers: { a: '1', b: '2' }, depends: ['U-2'], docs: { plan: `${NS}/units/U-1/docs/plan/new.md` } });
    expect(state?.runs).toHaveLength(1);
    expect(state?.commits).toHaveLength(1);
    expect(state?.evidence).toHaveLength(1);
    expect(state?.history).toEqual(['2026-12-14T12:00:00.000Z hello']);
    expect(state?.updated_at).toBe('2026-12-14T12:00:00.000Z');
  });

  it('last_activity keeps the latest event per email and agent', () => {
    const { state } = replayUnit([
      created({ at: '2026-12-14T10:00:00.000Z' }),
      ev('activity', {}, { actor: bob, at: '2026-12-14T10:01:00.000Z' }),
      adv('build', { at: '2026-12-14T10:02:00.000Z' }),
    ]);
    expect(state?.last_activity).toEqual([
      { email: 'bob@example.com', agent: 's2', at: '2026-12-14T10:01:00.000Z' },
      { email: 'ada@example.com', agent: 's1', at: '2026-12-14T10:02:00.000Z' },
    ]);
  });

  it('follows the given order, not at', () => {
    const late = adv('build', { at: '2026-12-14T10:30:00.000Z' });
    const early = adv('review', { at: '2026-12-14T10:01:00.000Z' });
    expect(replayUnit([created(), late, early]).state?.stage).toBe('review');
  });

  it('mutating replayed state does not affect a second replay', () => {
    const th = { id: 't', author: 'a', body: 'b', resolved: false };
    const events = [
      created(),
      ev('claim.taken', { acknowledged: ['x'], takeover_of: null }),
      ev('evidence.recorded', { record: { kind: 'self_critique', cycle: 0, recorded_at: 'a', payload: { k: [1] } } }),
      prRec(),
      ev('pr.threads', { threads: [th] }),
      ev('field.set', { field: 'siblings', value: ['U-2'] }),
      report('build', 0),
      ev('run.recorded', { run: { id: 'r', command: 'c', exit: 0, summary: 's', log: 'l', started_at: 'a', ended_at: 'b' } }),
    ];
    const first = replayUnit(events).state!;
    first.pr!.threads[0]!.body = 'mutated';
    first.pr!.threads.push(th);
    (first.evidence[0]!.payload as { k: number[] }).k.push(2);
    first.claim!.acknowledged.push('y');
    first.siblings!.push('U-3');
    first.reports!.build![0]!.questions.push('q');
    first.runs[0]!.summary = 'mutated';
    first.timers.push({ stage: 'pr', started_at: 'z', ended_at: null, idle_gaps_ms: 0 });
    expect(replayUnit(events).state).toEqual(replayUnit(events.map((e) => structuredClone(e))).state);
    const second = replayUnit(events).state!;
    expect(second.pr!.threads).toEqual([th]);
    expect(second.claim!.acknowledged).toEqual(['x']);
    expect((second.evidence[0]!.payload as { k: number[] }).k).toEqual([1]);
  });

  it('an event that throws is skipped and replay goes on (I5)', () => {
    const broken = { ...created(), at: 'not a date' };
    const good = created();
    const { state, skipped } = replayUnit([broken, good]);
    expect(state?.claim?.id).toBe(good.id);
    expect(skipped).toEqual([{ id: broken.id, reason: expect.stringContaining('could not be applied') }]);
  });

  it('a report stage named like an Object member is an ordinary key (I5)', () => {
    for (const stage of ['toString', '__proto__', 'constructor']) {
      const { state, skipped } = replayUnit([created(), report('define', 0), report(stage, 0), report(stage, 0)]);
      expect(skipped).toEqual([]);
      expect(Object.getOwnPropertyDescriptor(state!.reports!, stage)?.value).toHaveLength(2);
    }
  });

  it('replay is deterministic', () => {
    vi.useFakeTimers();
    try {
      const events = [created(), adv('build'), ev('history.note', { text: 'x' })];
      vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
      const a = replayUnit(events);
      vi.setSystemTime(new Date('2031-06-06T00:00:00Z'));
      const b = replayUnit(events);
      expect(b).toEqual(a);
      expect(a.state?.created_at).toBe(events[0]!.at);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('replayLedger', () => {
  const entry = { id: 'L-ABC123', repo: NS, kind: 'ask', text: 't', origin_unit: null, created_at: '2026-12-14T10:00:00.000Z', status: 'open', notes: ['n0'] };
  const lo = { unit: null, ledger: 'L-ABC123' };

  it('ledger replay applies updates in order', () => {
    const got = replayLedger([
      ev('ledger.added', { entry }, lo),
      ev('ledger.updated', { patch: { status: 'rechecked', notes: ['n1'], last_checked_unit: 'U-2' } }, lo),
      ev('ledger.updated', { patch: { status: 'closed', closed_reason: 'done', notes: ['n2'] } }, lo),
    ]);
    expect(got).toMatchObject({ status: 'closed', closed_reason: 'done', last_checked_unit: 'U-2', notes: ['n0', 'n1', 'n2'] });
  });

  it('returns null without ledger.added', () => {
    expect(replayLedger([ev('ledger.updated', { patch: { status: 'closed' } }, lo)])).toBeNull();
    expect(replayLedger([])).toBeNull();
  });
});

describe('replayUnit awaiting_answer', () => {
  const blockedRep = (stage: string, questions: string[]): HarnessEvent =>
    ev('report.recorded', { report: { stage, cycle: 0, outcome: 'blocked', summary: 's', questions, artifacts: {}, at: '2026-12-14T10:00:00.000Z' } });

  it('is true after a blocked report with questions', () => {
    expect(replayUnit([created(), blockedRep('define', ['Which API?'])]).state?.awaiting_answer).toBe(true);
  });
  it('stays false for a blocked report without questions, and on a fresh unit', () => {
    expect(replayUnit([created()]).state?.awaiting_answer).toBe(false);
    expect(replayUnit([created(), blockedRep('define', [])]).state?.awaiting_answer).toBe(false);
  });
  it('goes false on a later answers.recorded', () => {
    expect(replayUnit([created(), blockedRep('define', ['q']), ev('answers.recorded', { answers: { q: 'a' } })]).state?.awaiting_answer).toBe(false);
  });
  it('goes false on a later stage.advanced', () => {
    expect(replayUnit([created(), blockedRep('define', ['q']), adv('build')]).state?.awaiting_answer).toBe(false);
  });
  it('goes false on a later report for another stage', () => {
    expect(replayUnit([created(), blockedRep('define', ['q']), report('build', 0)]).state?.awaiting_answer).toBe(false);
  });
  it('validates against UnitStateSchema', () => {
    expect(UnitStateSchema.safeParse(replayUnit([created(), blockedRep('define', ['q'])]).state).success).toBe(true);
  });
});

describe('claim identity', () => {
  it('records the id of the event that set the claim, and a new id on every taking', () => {
    const first = created();
    const taken = ev('claim.taken', { acknowledged: [], takeover_of: first.id }, { actor: bob });
    const { state } = replayUnit([first, taken]);
    expect(state?.claim).toMatchObject({ id: taken.id, email: 'bob@example.com' });
    expect(replayUnit([first]).state?.claim?.id).toBe(first.id);
    expect(UnitStateSchema.safeParse(state).success).toBe(true);
  });
});

describe('claim compare-and-swap', () => {
  const carol: Actor = { email: 'carol@example.com', name: 'Carol', agent: 's3', machine: 'm3' };
  const adaTwo: Actor = { ...ada, agent: 's1b' };
  const take = (actor: Actor, of: string | null, acknowledged: string[] = []): HarnessEvent =>
    ev('claim.taken', { acknowledged, takeover_of: of }, { actor });
  const release = (actor: Actor): HarnessEvent => ev('claim.released', { reason: 'manual' }, { actor });

  /** Replay both orders of two racing events; whichever comes first in history wins, and losing is not an error. */
  function eitherOrder(before: HarnessEvent[], a: HarnessEvent, b: HarnessEvent): void {
    for (const [winner, loser] of [[a, b], [b, a]] as const) {
      const { state, skipped } = replayUnit([...before, winner, loser]);
      expect(state?.claim).toMatchObject({ id: winner.id, email: winner.actor.email, agent: winner.actor.agent });
      expect(skipped).toEqual([]);
    }
  }

  it('two claims of an unclaimed unit: the first in history wins', () => {
    eitherOrder([created(), release(ada)], take(bob, null), take(carol, null));
  });

  it('two takeovers of one stale claim: the first in history wins', () => {
    const first = created();
    eitherOrder([first], take(bob, first.id), take(carol, first.id));
  });

  it('two sessions of one person racing to resume: the first in history wins', () => {
    const first = created();
    eitherOrder([first], take(adaTwo, first.id), take({ ...ada, agent: 's1c' }, first.id));
  });

  it('a duplicate create: the first creator holds the unit in both orders', () => {
    const a = created();
    const b = created({ actor: bob });
    for (const [winner, loser] of [[a, b], [b, a]] as const) {
      const { state, skipped } = replayUnit([winner, loser]);
      expect(state?.claim).toMatchObject({ id: winner.id, email: winner.actor.email });
      expect(state?.created_by?.email).toBe(winner.actor.email);
      expect(skipped).toEqual([]);
    }
  });

  it('a duplicate create never re-pins the source: its source.md is ignored, a later pin is not (final wave B7)', () => {
    const doc = (actor: Actor, at: string, id: string) =>
      ev('doc.written', { name: 'source.md', file: `${NS}/units/U-1/docs/source.md/${id}.md` }, { actor, at });
    const a = created();
    const aDoc = doc(ada, a.at, a.id);
    const b = created({ actor: bob });
    const bDoc = doc(bob, b.at, b.id);
    const { state, skipped } = replayUnit([a, aDoc, b, bDoc]);
    expect(state?.docs?.['source.md']).toBe(`${NS}/units/U-1/docs/source.md/${a.id}.md`);
    expect(skipped).toEqual([]); // valid history that lost, not a bad event
    // also when the duplicate create takes a released unit's claim
    const released = replayUnit([a, aDoc, ev('claim.released', { reason: 'manual' }), b, bDoc]).state;
    expect(released?.claim?.email).toBe(bob.email);
    expect(released?.docs?.['source.md']).toBe(`${NS}/units/U-1/docs/source.md/${a.id}.md`);
    // a pin in a later batch (spec pin) still replaces it
    const pin = doc(ada, new Date(Date.UTC(2026, 11, 14, 12)).toISOString(), 'pin');
    expect(replayUnit([a, aDoc, b, bDoc, pin]).state?.docs?.['source.md']).toBe(`${NS}/units/U-1/docs/source.md/pin.md`);
  });

  it('the acknowledgement of a losing create does not move or touch the claim', () => {
    const a = created();
    const { state } = replayUnit([a, created({ actor: bob }), take(bob, null, ['multiple_claims'])]);
    expect(state?.claim).toMatchObject({ id: a.id, email: ada.email, acknowledged: [] });
  });

  it('a late release by a former holder does not clear the new claim, in either order', () => {
    const first = created();
    const bobs = take(bob, first.id);
    const late = release(ada);
    for (const events of [[first, bobs, late], [first, late, bobs]]) {
      const { state, skipped } = replayUnit(events);
      expect(state?.claim).toMatchObject({ id: bobs.id, email: bob.email });
      expect(skipped).toEqual([]);
    }
  });

  it('a release needs the holder email and agent', () => {
    const first = created();
    for (const who of [bob, adaTwo, { ...bob, agent: ada.agent }]) {
      expect(replayUnit([first, release(who)]).state?.claim?.id).toBe(first.id);
    }
    expect(replayUnit([first, release(ada)]).state?.claim).toBeNull();
  });

  it('a takeover of a claim that has since been replaced loses', () => {
    const first = created();
    const carols = take(carol, null);
    expect(replayUnit([first, release(ada), carols, take(bob, first.id)]).state?.claim?.id).toBe(carols.id);
  });

  it('a claim by the holder unions the acknowledged codes and keeps the claim id', () => {
    const first = created();
    const { state } = replayUnit([first, take(ada, null, ['a', 'b']), take(ada, null, ['b', 'c'])]);
    expect(state?.claim).toMatchObject({ id: first.id, at: first.at, acknowledged: ['a', 'b', 'c'] });
  });
});
