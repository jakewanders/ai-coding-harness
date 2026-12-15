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
    const t = ackToken('SIT-1', ada, w);
    expect(t).toMatch(/^[0-9a-f]{12}$/);
    expect(ackToken('SIT-1', ada, [...w].reverse())).toBe(t);
    const later = checkStart('SIT-1', ada, v, new Date(NOW.getTime() + 60_000), STALE);
    expect(ackToken('SIT-1', ada, later)).toBe(t);
  });

  it('changes with the unit, the codes or the units', () => {
    const t = ackToken('SIT-1', ada, w);
    expect(ackToken('SIT-2', ada, w)).not.toBe(t);
    expect(ackToken('SIT-1', ada, w.slice(1))).not.toBe(t);
    expect(ackToken('SIT-1', ada, w.map((x) => ({ ...x, units: [...x.units, 'SIT-99'] })))).not.toBe(t);
  });

  it('is invalid after the holder changes, even for the same person taking it again', () => {
    const before = ackToken('SIT-1', ada, check('SIT-1', ada, view([held('SIT-1', maria, 2)])));
    const afterOther = ackToken('SIT-1', ada, check('SIT-1', ada, view([held('SIT-1', { ...maria, agent: 'sess-maria-99' }, 2, {}, 'claim-later')])));
    const afterRetake = ackToken('SIT-1', ada, check('SIT-1', ada, view([held('SIT-1', maria, 2, {}, 'claim-retaken')])));
    expect(afterOther).not.toBe(before);
    expect(afterRetake).not.toBe(before);
  });
});

describe('ackToken is the proof of one consent (R45)', () => {
  const warning = (code: StartWarning['code'], ...units: string[]): StartWarning => ({ code, message: 'm', units });

  it('binds the actor email and agent', () => {
    const w = [warning('depends_unfinished', 'A')];
    const token = ackToken('U', ada, w);
    expect(ackToken('U', maria, w)).not.toBe(token);
    expect(ackToken('U', { ...ada, agent: 'sess-ada-2' }, w)).not.toBe(token);
    const renamed: Actor = { ...ada, name: 'Renamed', machine: 'm9' };
    expect(ackToken('U', renamed, w)).toBe(token);
  });

  it('leaves multiple_claims out of the token (R63)', () => {
    const asked = [warning('depends_unfinished', 'A')];
    expect(ackToken('U', ada, [...asked, warning('multiple_claims', 'B')])).toBe(ackToken('U', ada, asked));
    expect(ackToken('U', ada, [warning('multiple_claims', 'B')])).toBe(ackToken('U', ada, []));
  });

  it('binds each code to its units', () => {
    expect(ackToken('U', ada, [warning('depends_unfinished', 'A'), warning('file_overlap', 'B')]))
      .not.toBe(ackToken('U', ada, [warning('depends_unfinished', 'B'), warning('file_overlap', 'A')]));
    expect(ackToken('U', ada, [warning('depends_unfinished', 'A'), warning('file_overlap', 'A', 'B')]))
      .not.toBe(ackToken('U', ada, [warning('depends_unfinished', 'A', 'B'), warning('file_overlap', 'A')]));
    expect(ackToken('U', ada, [warning('multiple_claims', 'B', 'A'), warning('waiting_on_you', 'C')]))
      .toBe(ackToken('U', ada, [warning('waiting_on_you', 'C'), warning('multiple_claims', 'A', 'B')]));
  });

  it('tells apart units whose long ids share their first 60 characters', () => {
    const token = (dep: string) => ackToken('U', ada, check('U', ada, view([unit('U', { depends: [`${'x'.repeat(70)}${dep}`] })])));
    expect(token('1')).not.toBe(token('2'));
  });
});

describe('warning text is bounded (I7)', () => {
  const many = (n: number, fn: (i: number) => UnitState): UnitState[] => Array.from({ length: n }, (_, i) => fn(i));

  it('lists at most 5 items, then and N more', () => {
    const w = check('SIT-1', ada, view([unit('SIT-1', { depends: ['D-1', 'D-2', 'D-3', 'D-4', 'D-5', 'D-6', 'D-7', 'D-8'] })]));
    expect(w[0]!.message).toBe(
      'SIT-1 waits on D-1, which has not been started, D-2, which has not been started, D-3, which has not been started, D-4, which has not been started, D-5, which has not been started and 3 more.',
    );
    expect(w[0]!.units).toHaveLength(8);
    const m = check('NEW-1', ada, view(many(8, (i) => held(`H-${i}`, ada, 1))));
    expect(m[0]!.message).toBe('This agent already holds H-0, H-1, H-2, H-3, H-4 and 3 more. Starting NEW-1 means juggling 9 units.');
  });

  it('a file list says how many more', () => {
    const shared = ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts'];
    const w = check('SIT-1', ada, view([unit('SIT-1'), held('SIT-2', maria, 1)], { 'SIT-1': { predicted: shared }, 'SIT-2': { predicted: shared } }));
    expect(w[0]!.message).toBe('SIT-1 may touch files that SIT-2 (a.ts, b.ts, c.ts and 2 more) also touch.');
  });

  it('a dependency that cannot be read is not described as never started', () => {
    const v = { ...view([unit('SIT-1', { depends: ['LOST-1'] })]), unreadable: new Set(['LOST-1']) };
    expect(check('SIT-1', ada, v)[0]!.message).toBe('SIT-1 waits on LOST-1, which cannot be read.');
  });

  it('every message stays a sentence of at most 500 characters, whatever a teammate wrote', () => {
    const long = (prefix: string, i: number) => `${prefix}-${i}-`.padEnd(100, 'x');
    const id = 'T'.repeat(100);
    const q: Report = { stage: 'define', cycle: 0, outcome: 'blocked', summary: 's', questions: ['q?'], artifacts: {}, at: minsAgo(2) };
    const others = many(300, (i) => held(long('W', i), ada, 1, { awaiting_answer: true, reports: { define: [q] } }));
    const loud = { ...maria, name: 'N'.repeat(5000), agent: 'A'.repeat(5000) };
    const depends = Array.from({ length: 5000 }, (_, i) => long('D', i)).concat(others.map((o) => o.id));
    const paths = ['a', 'b', 'c', 'd'].map((f) => `${f}/${'p'.repeat(400)}.ts`);
    const files = Object.fromEntries([id, ...others.map((o) => o.id)].map((k) => [k, { predicted: paths }]));
    const w = check(id, ada, view([held(id, loud, 2, { depends }), ...others], files));
    expect(codes(w)).toEqual(['claimed_by_other', 'depends_unfinished', 'file_overlap', 'multiple_claims', 'waiting_on_you']);
    for (const x of w) {
      expect(x.message.length, x.code).toBeLessThanOrEqual(500);
      expect(x.message, x.code).toMatch(/\.$/);
      if (x.units.length > 1) expect(x.message, x.code).toMatch(/ and \d+ more/);
    }
    expect(w[1]!.units).toHaveLength(5300);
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
