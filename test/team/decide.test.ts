import { describe, expect, it } from 'vitest';
import type { EventDraft } from '../../src/store/events.js';
import { createState, type UnitState } from '../../src/store/state.js';
import { ackToken, checkStart, type TeamView } from '../../src/team/check.js';
import { staleMinutesOf } from '../../src/team/claims.js';
import { decideClaim, decideWrite, needsClaim } from '../../src/team/decide.js';
import type { Actor } from '../../src/team/identity.js';

const NOW = new Date('2026-12-14T12:00:00.000Z');
const ada: Actor = { email: 'ada@example.com', name: 'Ada', agent: 'a1', machine: 'm1' };
const adaTwo: Actor = { ...ada, agent: 'a2' };
const bob: Actor = { email: 'bob@example.com', name: 'Bob', agent: 'b1', machine: 'm2' };

function unit(holder: Actor | null, idle = 1, acknowledged: string[] = []): UnitState {
  const at = new Date(NOW.getTime() - idle * 60_000).toISOString();
  const base = createState(
    { id: 'U-1', repo: 'example.test/acme/app', tracked: true, source: { kind: 'text', ref: null, pinned: false }, mode: 'thorough', base_branch: 'main' },
    () => NOW,
  );
  return { ...base, claim: holder && { id: 'claim-1', email: holder.email, name: holder.name, agent: holder.agent, at, acknowledged, takeover_of: null } };
}
const view = (...units: UnitState[]): TeamView => ({ ns: 'example.test/acme/app', units: new Map(units.map((u) => [u.id, u])), files: new Map() });

describe('decideWrite', () => {
  it.each([
    ['the holder', unit(ada), ada, 'held'],
    ['the holder, however long idle', unit(ada, 999), ada, 'held'],
    ['another session after 16 min', unit(ada, 16), adaTwo, 'resume'],
    ['another session within 15 min', unit(ada, 15), adaTwo, 'refused'],
    ['someone else', unit(ada), bob, 'refused'],
    ['someone else on a stale claim', unit(ada, 999), bob, 'refused'],
    ['an unclaimed unit', unit(null), ada, 'refused'],
  ])('%s', (_name, state, actor, kind) => {
    expect(decideWrite(state, actor, NOW, 120).kind).toBe(kind);
  });

  it('a resume replaces the old claim by id and carries the acknowledged codes over', () => {
    expect(decideWrite(unit(ada, 20, ['depends_unfinished']), adaTwo, NOW, 120)).toEqual({
      kind: 'resume', claim: { takeover_of: 'claim-1', acknowledged: ['depends_unfinished'] },
    });
  });
});

describe('decideClaim', () => {
  it('takes an unclaimed or unknown unit without warnings', () => {
    const take = { kind: 'take', claim: { takeover_of: null, acknowledged: [] }, info: [] };
    expect(decideClaim('U-1', ada, view(unit(null)), NOW, 120)).toEqual(take);
    expect(decideClaim('U-9', ada, view(), NOW, 120)).toEqual(take);
  });

  it('asks on warnings until the matching token comes back', () => {
    const v = view(unit(ada));
    const warnings = checkStart('U-1', bob, v, NOW, 120);
    expect(decideClaim('U-1', bob, v, NOW, 120)).toEqual({ kind: 'confirm', warnings });
    expect(decideClaim('U-1', bob, v, NOW, 120, 'nope')).toEqual({ kind: 'confirm', warnings });
    expect(decideClaim('U-1', bob, v, NOW, 120, ackToken('U-1', bob, warnings))).toEqual({
      kind: 'take', claim: { takeover_of: 'claim-1', acknowledged: ['claimed_by_other'] }, info: [],
    });
  });

  it('takes without asking when the only warning is multiple_claims, and passes it on as info (R63)', () => {
    const held = { ...unit(ada), id: 'U-2' };
    const v = view(unit(null), held);
    const info = checkStart('U-1', ada, v, NOW, 120);
    expect(info.map((w) => w.code)).toEqual(['multiple_claims']);
    expect(decideClaim('U-1', ada, v, NOW, 120)).toEqual({ kind: 'take', claim: { takeover_of: null, acknowledged: [] }, info });
  });

  it('asks only about the warnings that ask, and acknowledges only those (R63)', () => {
    const held = { ...unit(ada), id: 'U-2' };
    const taken = unit(bob);
    const v = view(taken, held);
    const all = checkStart('U-1', ada, v, NOW, 120);
    expect(all.map((w) => w.code)).toEqual(['claimed_by_other', 'multiple_claims']);
    const asked = decideClaim('U-1', ada, v, NOW, 120);
    expect(asked).toEqual({ kind: 'confirm', warnings: [all[0]] });
    expect(decideClaim('U-1', ada, v, NOW, 120, ackToken('U-1', ada, [all[0]!]))).toEqual({
      kind: 'take', claim: { takeover_of: 'claim-1', acknowledged: ['claimed_by_other'] }, info: [all[1]],
    });
  });

  it('never asks a holder or a resuming session', () => {
    const waiting = { ...unit(ada, 30), awaiting_answer: true };
    const other = { ...waiting, id: 'U-2' };
    expect(decideClaim('U-1', ada, view(waiting, other), NOW, 120).kind).toBe('held');
    expect(decideClaim('U-1', adaTwo, view(waiting, other), NOW, 120).kind).toBe('resume');
  });
});

describe('needsClaim', () => {
  const free: EventDraft[] = [
    { type: 'answers.recorded', data: { answers: {} } },
    { type: 'history.note', data: { text: 'x' } },
    { type: 'activity', data: {} },
  ];
  it('exempts answers, notes and activity only while no docs are captured', () => {
    expect(needsClaim(free, false)).toBe(false);
    expect(needsClaim(free, true)).toBe(true);
    expect(needsClaim([...free, { type: 'depends.set', data: { on: [] } }], false)).toBe(true);
  });
});

describe('staleMinutesOf', () => {
  it('reads the configured limit and defaults to 120', () => {
    expect(staleMinutesOf({ schema: 1, team: { stale_after_minutes: 30 } })).toBe(30);
    expect(staleMinutesOf({ schema: 1 })).toBe(120);
  });
});
