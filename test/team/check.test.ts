import { describe, expect, it } from 'vitest';
import { createState, type Report, type UnitState } from '../../src/store/state.js';
import { ackToken, checkStart, editTimeWarnings, safeText, type StartWarning, type TeamView } from '../../src/team/check.js';
import type { Actor } from '../../src/team/identity.js';

const NOW = new Date('2026-12-14T12:00:00.000Z');
const minsAgo = (m: number): string => new Date(NOW.getTime() - m * 60_000).toISOString();
const STALE = 120;
const ada: Actor = { email: 'ada@example.com', name: 'Ada Byron', agent: 'sess-ada-1', machine: 'm1' };
const maria: Actor = { email: 'maria@example.com', name: 'Maria Lopez', agent: 'sess-maria-77', machine: 'm2' };

function unit(id: string, over: Partial<UnitState> = {}): UnitState {
  return { ...createState({ id, repo: 'local/x', tracked: true, source: { kind: 'text', ref: null, pinned: false }, mode: 'thorough', base_branch: 'main' }), ...over };
}
function held(id: string, by: Actor, idleMin: number, over: Partial<UnitState> = {}, claimId = `claim-${id}-${by.agent}`): UnitState {
  return unit(id, {
    claim: { id: claimId, email: by.email, name: by.name, agent: by.agent, at: minsAgo(idleMin + 5), acknowledged: [], takeover_of: null },
    last_activity: [{ email: by.email, agent: by.agent, at: minsAgo(idleMin) }],
    ...over,
  });
}
function done(id: string): UnitState {
  const report: Report = { stage: 'wrap_up', cycle: 0, outcome: 'done', summary: 's', questions: [], artifacts: {}, at: minsAgo(1) };
  return unit(id, { stage: 'wrap_up', reports: { wrap_up: [report] } });
}
function view(units: UnitState[], files: Record<string, { predicted?: string[]; committed?: string[] }> = {}): TeamView {
  return {
    ns: 'local/x',
    units: new Map(units.map((u) => [u.id, u])),
    files: new Map(Object.entries(files).map(([k, v]) => [k, { predicted: v.predicted ?? [], committed: v.committed ?? [] }])),
  };
}
const check = (id: string, actor: Actor, v: TeamView): StartWarning[] => checkStart(id, actor, v, NOW, STALE);
const codes = (w: StartWarning[]): string[] => w.map((x) => x.code);

describe('checkStart', () => {
  it('has no warnings for an unclaimed unit with no deps', () => {
    expect(check('SIT-42', ada, view([unit('SIT-42')]))).toEqual([]);
  });

  it('has no warnings for a unit absent from the view when nothing else applies', () => {
    expect(check('NEW-1', ada, view([unit('SIT-1')]))).toEqual([]);
  });

  it('claimed_by_other names the person, short agent and idle time', () => {
    const w = check('SIT-42', ada, view([held('SIT-42', maria, 4)]));
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({ code: 'claimed_by_other', units: ['SIT-42'], claim: 'claim-SIT-42-sess-maria-77' });
    expect(w[0]!.message).toBe('SIT-42 is claimed by Maria Lopez (agent sess-mar, active 4 min ago).');
  });

  it('stale_claim when someone else has been idle past the limit', () => {
    const w = check('SIT-42', ada, view([held('SIT-42', maria, 200)]));
    expect(codes(w)).toEqual(['stale_claim']);
    expect(w[0]!.message).toContain('stale claim by Maria Lopez');
    expect(w[0]!.message).toContain('3 h ago');
  });

  it('same_person_parallel when your other session was active within 15 minutes', () => {
    const other = { ...ada, agent: 'sess-ada-2' };
    expect(codes(check('SIT-42', ada, view([held('SIT-42', other, 5)])))).toEqual(['same_person_parallel']);
  });

  it('never warns a holder about their own claim, resumed or current', () => {
    const other = { ...ada, agent: 'sess-ada-2' };
    expect(check('SIT-42', ada, view([held('SIT-42', ada, 1)]))).toEqual([]);
    expect(check('SIT-42', ada, view([held('SIT-42', other, 30)]))).toEqual([]);
  });

  it('depends_unfinished names each dependency and its status; an absent dependency is unfinished', () => {
    const v = view([
      unit('SIT-47', { depends: ['SIT-42', 'SIT-43', 'SIT-44', 'SIT-45'] }),
      held('SIT-42', maria, 3),
      unit('SIT-43'),
      done('SIT-44'),
    ]);
    const w = check('SIT-47', ada, v);
    expect(codes(w)).toEqual(['depends_unfinished']);
    expect(w[0]!.units).toEqual(['SIT-42', 'SIT-43', 'SIT-45']);
    expect(w[0]!.message).toBe('SIT-47 waits on SIT-42, which is in progress, SIT-43, which is ready and SIT-45, which has not been started.');
  });

  it('a dependency that waits on itself is unfinished', () => {
    expect(codes(check('SIT-1', ada, view([unit('SIT-1', { depends: ['SIT-1'] })])))).toEqual(['depends_unfinished']);
  });

  describe('file_overlap', () => {
    const mine = unit('SIT-50');
    it('fires on predicted-file jaccard at the threshold, only for units in flight', () => {
      const v = view([mine, held('SIT-51', maria, 3), unit('SIT-52'), done('SIT-53')], {
        'SIT-50': { predicted: ['src/a.ts', 'src/b.ts'] },
        'SIT-51': { predicted: ['src/a.ts', 'src/c.ts', 'src/d.ts'] },
        'SIT-52': { predicted: ['src/a.ts', 'src/b.ts'] },
        'SIT-53': { predicted: ['src/a.ts', 'src/b.ts'], committed: ['src/a.ts'] },
      });
      const w = check('SIT-50', ada, v);
      expect(codes(w)).toEqual(['file_overlap']);
      expect(w[0]!.units).toEqual(['SIT-51']);
      expect(w[0]!.message).toContain('src/a.ts');
    });

    it('fires when a predicted file is in another unit committed list even with a low jaccard', () => {
      const other = unit('SIT-60', { commits: [{ sha: 'a'.repeat(40), message: 'm', at: minsAgo(9), cycle: 0, files: ['src/a.ts'] }] });
      const v = view([mine, other], {
        'SIT-50': { predicted: ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts', 'src/e.ts', 'src/f.ts'] },
        'SIT-60': { predicted: ['x/1.ts', 'x/2.ts', 'x/3.ts', 'x/4.ts', 'x/5.ts', 'x/6.ts'], committed: ['src/a.ts'] },
      });
      expect(codes(check('SIT-50', ada, v))).toEqual(['file_overlap']);
    });

    it('stays quiet below the threshold or with no predicted files', () => {
      const low = view([mine, held('SIT-61', maria, 3)], {
        'SIT-50': { predicted: ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts'] },
        'SIT-61': { predicted: ['a.ts', 'g.ts', 'h.ts', 'i.ts', 'j.ts', 'k.ts', 'l.ts', 'm.ts', 'n.ts'] },
      });
      expect(check('SIT-50', ada, low)).toEqual([]);
      expect(check('SIT-50', ada, view([mine, held('SIT-62', maria, 3)], { 'SIT-62': { predicted: ['a.ts'] } }))).toEqual([]);
    });
  });

  it('multiple_claims counts other units held by the same person and agent, not done or stale', () => {
    const otherSession = { ...ada, agent: 'sess-ada-2' };
    const v = view([
      held('SIT-1', ada, 3),
      held('SIT-2', ada, 3),
      held('SIT-3', ada, 500),
      held('SIT-4', otherSession, 3),
      held('SIT-5', maria, 3),
      held('SIT-6', ada, 3, { stage: 'wrap_up', reports: { wrap_up: [{ stage: 'wrap_up', cycle: 0, outcome: 'done', summary: 's', questions: [], artifacts: {}, at: minsAgo(1) }] } }),
    ]);
    const w = check('SIT-9', ada, v);
    expect(codes(w)).toEqual(['multiple_claims']);
    expect(w[0]!.units).toEqual(['SIT-1', 'SIT-2']);
  });

  it('waiting_on_you counts open questions on units you hold', () => {
    const q: Report = { stage: 'define', cycle: 0, outcome: 'blocked', summary: 's', questions: ['a?', 'b?'], artifacts: {}, at: minsAgo(2) };
    const v = view([
      held('SIT-1', ada, 3, { awaiting_answer: true, reports: { define: [q] } }),
      held('SIT-2', maria, 3, { awaiting_answer: true, reports: { define: [q] } }),
      held('SIT-3', ada, 3),
    ]);
    const w = check('SIT-9', ada, v).filter((x) => x.code === 'waiting_on_you');
    expect(w).toHaveLength(1);
    expect(w[0]!.units).toEqual(['SIT-1']);
    expect(w[0]!.message).toBe('2 open questions are waiting on you in SIT-1.');
  });

  it('reports every current warning together, in a fixed order', () => {
    const v = view([
      held('SIT-1', maria, 2, { depends: ['SIT-7'] }),
      held('SIT-2', ada, 3),
    ]);
    expect(codes(check('SIT-1', ada, v))).toEqual(['claimed_by_other', 'depends_unfinished', 'multiple_claims']);
  });

  it('strips control characters from names, agents and ids in messages', () => {
    const evil = { ...maria, name: 'Mal\u001b[31m\nINJECT\u0000 ' + 'x'.repeat(200), agent: 'ag\u0007ent\nid-with-a-very-long-suffix' };
    const w = check('SIT-1', ada, view([held('SIT-1', evil, 2)]));
    expect(w[0]!.message).not.toMatch(/[\u0000-\u001f\u007f]/);
    expect(w[0]!.message.length).toBeLessThan(200);
    expect(safeText('a b\tc')).toBe('a b c');
  });
});

describe('ackToken', () => {
  const v = view([held('SIT-1', maria, 2, { depends: ['SIT-7'] }), held('SIT-2', ada, 3)]);
  const w = check('SIT-1', ada, v);

  it('is 12 hex characters and stable across warning order and idle time', () => {
    const t = ackToken('SIT-1', w);
    expect(t).toMatch(/^[0-9a-f]{12}$/);
    expect(ackToken('SIT-1', [...w].reverse())).toBe(t);
    const later = checkStart('SIT-1', ada, v, new Date(NOW.getTime() + 60_000), STALE);
    expect(ackToken('SIT-1', later)).toBe(t);
  });

  it('changes with the unit, the codes or the units', () => {
    const t = ackToken('SIT-1', w);
    expect(ackToken('SIT-2', w)).not.toBe(t);
    expect(ackToken('SIT-1', w.slice(1))).not.toBe(t);
    expect(ackToken('SIT-1', w.map((x) => ({ ...x, units: [...x.units, 'SIT-99'] })))).not.toBe(t);
  });

  it('is invalid after the holder changes, even for the same person taking it again', () => {
    const before = ackToken('SIT-1', check('SIT-1', ada, view([held('SIT-1', maria, 2)])));
    const afterOther = ackToken('SIT-1', check('SIT-1', ada, view([held('SIT-1', { ...maria, agent: 'sess-maria-99' }, 2, {}, 'claim-later')])));
    const afterRetake = ackToken('SIT-1', check('SIT-1', ada, view([held('SIT-1', maria, 2, {}, 'claim-retaken')])));
    expect(afterOther).not.toBe(before);
    expect(afterRetake).not.toBe(before);
  });
});

describe('editTimeWarnings', () => {
  it('returns only the claim warnings and ignores deps, overlap, other claims and questions', () => {
    const v = view([held('SIT-1', maria, 2, { depends: ['SIT-7'] }), held('SIT-2', ada, 3)], { 'SIT-1': { predicted: ['a.ts'] } });
    expect(codes(editTimeWarnings('SIT-1', ada, v, NOW, STALE))).toEqual(['claimed_by_other']);
    expect(codes(editTimeWarnings('SIT-1', ada, view([held('SIT-1', maria, 300)]), NOW, STALE))).toEqual(['stale_claim']);
    expect(codes(editTimeWarnings('SIT-1', ada, view([held('SIT-1', { ...ada, agent: 's2' }, 3)]), NOW, STALE))).toEqual(['same_person_parallel']);
  });

  it('is empty for the holder, an unclaimed unit, and a unit absent from the view', () => {
    const dep = unit('SIT-1', { depends: ['SIT-7'] });
    expect(editTimeWarnings('SIT-1', ada, view([held('SIT-1', ada, 2, { depends: ['SIT-7'] })]), NOW, STALE)).toEqual([]);
    expect(editTimeWarnings('SIT-1', ada, view([dep]), NOW, STALE)).toEqual([]);
    expect(editTimeWarnings('NOPE', ada, view([dep]), NOW, STALE)).toEqual([]);
  });
});
