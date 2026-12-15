import { describe, expect, it } from 'vitest';
import { DEFAULTS } from '../../src/config/defaults.js';
import { resolveMode } from '../../src/modes.js';
import { MAX_BUILD_FAILURES, MAX_OTHER_FAILURES, MAX_REVIEW_CYCLES, routeNext } from '../../src/conductor/route.js';
import { createState, type Report, type ReviewVerdict, type StageName, type UnitState } from '../../src/store/state.js';
import { STATUS_ORDER, claimRelation, deriveStatus, isStale, lastActivity } from '../../src/team/claims.js';
import type { Actor } from '../../src/team/identity.js';

const NOW = new Date('2026-12-14T12:00:00.000Z');
const minsAgo = (m: number): string => new Date(NOW.getTime() - m * 60_000).toISOString();
const ada: Actor = { email: 'ada@example.com', name: 'Ada', agent: 's1', machine: 'm1' };
const adaNew: Actor = { ...ada, agent: 's9' };
const bob: Actor = { email: 'bob@example.com', name: 'Bob', agent: 's2', machine: 'm2' };
const STALE = 120;
const mode = resolveMode('thorough', DEFAULTS);

function unit(id: string, over: Partial<UnitState> = {}): UnitState {
  return { ...createState({ id, repo: 'local/x', tracked: true, source: { kind: 'text', ref: null, pinned: false }, mode: 'thorough', base_branch: 'main' }), ...over };
}
function claimed(by: Actor, claimAgoMin: number, over: Partial<UnitState> = {}, activityAgoMin: number = claimAgoMin): UnitState {
  return unit('U-1', {
    claim: { email: by.email, name: by.name, agent: by.agent, at: minsAgo(claimAgoMin), acknowledged: [], takeover_of: null },
    last_activity: [{ email: by.email, agent: by.agent, at: minsAgo(activityAgoMin) }],
    ...over,
  });
}
function rep(stage: StageName, outcome: Report['outcome'], over: Partial<Report> = {}, cycle = 0): Report {
  return { stage, cycle, outcome, summary: 's', questions: [], artifacts: {}, at: minsAgo(1), ...over };
}
function withReports(stage: StageName, reports: Report[], over: Partial<UnitState> = {}): UnitState {
  const grouped: Record<string, Report[]> = {};
  for (const r of reports) (grouped[r.stage] ??= []).push(r);
  return unit('U-1', { stage, reports: grouped, ...over });
}
const none = new Map<string, UnitState>();
const status = (s: UnitState, others = none) => deriveStatus(s, others, NOW, STALE);

describe('STATUS_ORDER', () => {
  it('is the board order', () => {
    expect([...STATUS_ORDER]).toEqual(['ready', 'in_progress', 'waiting_on_human', 'blocked', 'stale', 'done']);
  });
});

describe('lastActivity', () => {
  const s = unit('U-1', { last_activity: [
    { email: 'ada@example.com', agent: 's1', at: minsAgo(30) },
    { email: 'ada@example.com', agent: 's9', at: minsAgo(5) },
    { email: 'bob@example.com', agent: 's2', at: minsAgo(1) },
  ] });
  it('returns the latest across a person, or for one agent', () => {
    expect(lastActivity(s, 'ada@example.com')).toBe(minsAgo(5));
    expect(lastActivity(s, 'ada@example.com', 's1')).toBe(minsAgo(30));
  });
  it('returns null without a match', () => {
    expect(lastActivity(s, 'zed@example.com')).toBeNull();
    expect(lastActivity(s, 'ada@example.com', 'nope')).toBeNull();
    expect(lastActivity(unit('U-2'), 'ada@example.com')).toBeNull();
  });
});

describe('claimRelation', () => {
  it('is none without a claim', () => {
    expect(claimRelation(unit('U-1'), ada, NOW, STALE)).toBe('none');
  });
  it('same email and agent is mine', () => {
    expect(claimRelation(claimed(ada, 5), ada, NOW, STALE)).toBe('mine');
  });
  it('same person new session after 16 min is mine_resume', () => {
    expect(claimRelation(claimed(ada, 16), adaNew, NOW, STALE)).toBe('mine_resume');
  });
  it('same person new session after 5 min is mine_parallel', () => {
    expect(claimRelation(claimed(ada, 5), adaNew, NOW, STALE)).toBe('mine_parallel');
  });
  it('uses claim.at when the holder has no activity entry', () => {
    const s = claimed(ada, 20, { last_activity: [] });
    expect(claimRelation(s, adaNew, NOW, STALE)).toBe('mine_resume');
  });
  it('uses the holder activity over an old claim.at', () => {
    expect(claimRelation(claimed(ada, 60, {}, 3), adaNew, NOW, STALE)).toBe('mine_parallel');
  });
  it('someone else is other_active, or other_stale past the threshold', () => {
    expect(claimRelation(claimed(bob, 10), ada, NOW, STALE)).toBe('other_active');
    expect(claimRelation(claimed(bob, 121), ada, NOW, STALE)).toBe('other_stale');
  });
});

describe('isStale', () => {
  it('claim stale after 121 min, fresh at 119', () => {
    expect(isStale(claimed(bob, 121), NOW, STALE)).toBe(true);
    expect(isStale(claimed(bob, 119), NOW, STALE)).toBe(false);
  });
  it('is false with no claim', () => {
    expect(isStale(unit('U-1'), NOW, STALE)).toBe(false);
  });
  it('counts any activity from the holder, not other people', () => {
    const s = claimed(bob, 200, { last_activity: [
      { email: 'bob@example.com', agent: 's2', at: minsAgo(200) },
      { email: 'bob@example.com', agent: 'other', at: minsAgo(10) },
      { email: 'ada@example.com', agent: 's1', at: minsAgo(1) },
    ] });
    expect(isStale(s, NOW, STALE)).toBe(false);
    expect(isStale(claimed(bob, 200, { last_activity: [{ email: 'ada@example.com', agent: 's1', at: minsAgo(1) }] }), NOW, STALE)).toBe(true);
  });
});

describe('deriveStatus', () => {
  it('done: wrap_up with a done report', () => {
    expect(status(withReports('wrap_up', [rep('wrap_up', 'done')], { claim: claimed(ada, 1).claim }))).toBe('done');
  });
  it('wrap_up without a done report is not done', () => {
    expect(status(withReports('wrap_up', [rep('wrap_up', 'failed')]))).toBe('ready');
  });
  it('waiting_on_human: awaiting_answer wins over blocked and in_progress', () => {
    const s = claimed(ada, 1, { awaiting_answer: true, depends: ['D-1'] });
    expect(status(s)).toBe('waiting_on_human');
  });
  it('blocked: depends on a unit that is not done or is missing', () => {
    const dep = unit('D-1', { stage: 'build' });
    expect(status(claimed(ada, 1, { depends: ['D-1'] }), new Map([['D-1', dep]]))).toBe('blocked');
    expect(status(claimed(ada, 1, { depends: ['D-gone'] }))).toBe('blocked');
  });
  it('a done dependency does not block', () => {
    const dep = withReports('wrap_up', [rep('wrap_up', 'done')], { id: 'D-1' });
    expect(status(claimed(ada, 1, { depends: ['D-1'] }), new Map([['D-1', dep]]))).toBe('in_progress');
  });
  it('blocked: two units that depend on each other, no infinite loop', () => {
    const a = unit('A', { depends: ['B'] });
    const b = unit('B', { depends: ['A'] });
    const others = new Map([['A', a], ['B', b]]);
    expect(status(a, others)).toBe('blocked');
    expect(status(b, others)).toBe('blocked');
  });
  it('blocked: failures beyond the cap', () => {
    const fails = (n: number) => Array.from({ length: n }, () => rep('build', 'failed'));
    expect(status(withReports('build', fails(MAX_BUILD_FAILURES + 1)))).toBe('blocked');
    expect(status(withReports('build', fails(MAX_BUILD_FAILURES)))).toBe('ready');
  });
  it('blocked: review verdict not ship at the cycle cap', () => {
    const s = withReports('review', [rep('review', 'done', { verdict: 'not_ready' }, MAX_REVIEW_CYCLES)], { cycle: MAX_REVIEW_CYCLES, reviews: { [MAX_REVIEW_CYCLES]: 'not_ready' } });
    expect(status(s)).toBe('blocked');
    const ship = withReports('review', [rep('review', 'done', { verdict: 'ship' }, MAX_REVIEW_CYCLES)], { cycle: MAX_REVIEW_CYCLES, reviews: { [MAX_REVIEW_CYCLES]: 'ship' } });
    expect(status(ship)).toBe('ready');
  });
  it('in_progress: active claim', () => {
    expect(status(claimed(bob, 10))).toBe('in_progress');
  });
  it('stale: claim gone stale', () => {
    expect(status(claimed(bob, 121))).toBe('stale');
  });
  it('ready: no claim', () => {
    expect(status(unit('U-1'))).toBe('ready');
    expect(status(unit('U-1', { claim: null }))).toBe('ready');
  });
});

describe('clock safety and boundaries (R23)', () => {
  it('a future last_activity does not keep a claim active past the stale window', () => {
    const s = claimed(bob, 121, { last_activity: [{ email: 'bob@example.com', agent: 's2', at: new Date(NOW.getTime() + 86_400_000).toISOString() }] });
    expect(claimRelation(s, ada, NOW, STALE)).toBe('other_stale');
  });
  it('a future claim.at is clamped to now', () => {
    const s = claimed(bob, -500, { last_activity: [] });
    expect(isStale(s, NOW, STALE)).toBe(false);
  });
  it('an unparseable activity falls back to claim.at; both unparseable is stale', () => {
    const bad = claimed(bob, 121, { last_activity: [{ email: 'bob@example.com', agent: 's2', at: 'garbage' }] });
    expect(isStale(bad, NOW, STALE)).toBe(true);
    const fresh = claimed(bob, 5, { last_activity: [{ email: 'bob@example.com', agent: 's2', at: 'garbage' }] });
    expect(isStale(fresh, NOW, STALE)).toBe(false);
    const both = claimed(bob, 5, { last_activity: [{ email: 'bob@example.com', agent: 's2', at: 'garbage' }] });
    both.claim!.at = 'garbage';
    expect(isStale(both, NOW, STALE)).toBe(true);
  });
  it('exactly 15 minutes is still parallel', () => {
    expect(claimRelation(claimed(ada, 15), adaNew, NOW, STALE)).toBe('mine_parallel');
  });
  it('exactly 120 minutes is still active', () => {
    expect(claimRelation(claimed(bob, 120), ada, NOW, STALE)).toBe('other_active');
  });
  it('self-dependency is blocked', () => {
    const a = unit('A', { depends: ['A'] });
    expect(status(a, new Map([['A', a]]))).toBe('blocked');
  });
});

describe('blocked pinned against routeNext (R7)', () => {
  const verdicts: ReviewVerdict[] = ['ship', 'needs_attention', 'not_ready'];
  const stages: StageName[] = ['define', 'build', 'review', 'pr'];
  it('failure cap: blocked exactly when routeNext says blocked', () => {
    for (const stage of stages) {
      const cap = stage === 'build' ? MAX_BUILD_FAILURES : MAX_OTHER_FAILURES;
      for (const n of [1, cap, cap + 1, cap + 2]) {
        const s = withReports(stage, Array.from({ length: n }, () => rep(stage, 'failed')));
        const routeBlocked = routeNext(s, mode, false).decision === 'blocked';
        expect(status(s) === 'blocked', `${stage} x${n}`).toBe(routeBlocked);
      }
    }
  });
  it('review cycle cap: blocked exactly when routeNext says blocked', () => {
    for (const cycle of [0, 1, MAX_REVIEW_CYCLES - 1, MAX_REVIEW_CYCLES]) {
      for (const verdict of verdicts) {
        const s = withReports('review', [rep('review', 'done', { verdict }, cycle)], { cycle, reviews: { [cycle]: verdict } });
        const routeBlocked = routeNext(s, mode, false).decision === 'blocked';
        expect(status(s) === 'blocked', `${verdict}@${cycle}`).toBe(routeBlocked);
      }
    }
  });
});

describe('every routeNext blocked branch (R22)', () => {
  const blockedCases: [string, UnitState, boolean][] = [
    ['blocked report with questions', withReports('build', [rep('build', 'blocked', { questions: ['Which?'] })], { awaiting_answer: true }), true],
    ['blocked report without questions', withReports('build', [rep('build', 'blocked')]), false],
    ['build failed past cap', withReports('build', Array.from({ length: MAX_BUILD_FAILURES + 1 }, () => rep('build', 'failed'))), false],
    ['other stage failed past cap', withReports('define', Array.from({ length: MAX_OTHER_FAILURES + 1 }, () => rep('define', 'failed'))), false],
    ['review without a verdict', withReports('review', [rep('review', 'done')]), false],
    ['review not ship at cycle cap', withReports('review', [rep('review', 'done', { verdict: 'needs_attention' }, MAX_REVIEW_CYCLES)], { cycle: MAX_REVIEW_CYCLES }), false],
    ['review verdict only in reviews map at cap', withReports('review', [rep('review', 'done', {}, MAX_REVIEW_CYCLES)], { cycle: MAX_REVIEW_CYCLES, reviews: { [MAX_REVIEW_CYCLES]: 'not_ready' } }), false],
  ];
  for (const [name, s, questions] of blockedCases) {
    it(name, () => {
      expect(routeNext(s, mode, false).decision).toBe('blocked');
      expect(status(s)).toBe(questions ? 'waiting_on_human' : 'blocked');
    });
  }
  it('an answered blocked report is neither blocked nor waiting, at any stage or cycle (R44)', () => {
    const answered = { questions: ['Which?'], answered: ['Which?'], verdict: 'not_ready' as const };
    for (const [stage, cycle] of [['build', 0], ['review', 0], ['review', MAX_REVIEW_CYCLES]] as const) {
      const s = withReports(stage, [rep(stage, 'blocked', answered, cycle)], { cycle, awaiting_answer: false, reviews: { [cycle]: 'not_ready' } });
      expect(routeNext(s, mode, false)).toMatchObject({ decision: 'proceed', next: stage });
      expect(status(s)).toBe('ready');
    }
  });
  it('review verdict in the report is read like routeNext (ship, no reviews map)', () => {
    const s = withReports('review', [rep('review', 'done', { verdict: 'ship' })]);
    expect(routeNext(s, mode, false).decision).not.toBe('blocked');
    expect(status(s)).toBe('ready');
  });
});
