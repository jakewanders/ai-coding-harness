import { describe, expect, it } from 'vitest';
import {
  EVENT_TYPES,
  EventSchema,
  newEventId,
  newLedgerId,
  type EventType,
} from '../../src/store/events.js';

const actor = { email: 'a@example.com', name: 'A', agent: 'sess-1', machine: 'laptop' };
const at = '2026-12-14T12:44:01.233Z';
const source = { kind: 'ticket', ref: 'ABC-1', pinned: true };
const report = { stage: 'build', cycle: 0, outcome: 'done', summary: 's', questions: [], artifacts: {}, at };
const run = { id: 'r1', command: 'npm test', exit: 0, summary: 'ok', log: 'l', started_at: at, ended_at: at };
const thread = { id: 't1', author: 'bot', body: 'fix', resolved: false };
const entry = {
  id: 'L-ABC123', repo: 'o/r', kind: 'ask', text: 'x', origin_unit: null, created_at: at, status: 'open',
};

const samples: Record<EventType, unknown> = {
  'unit.created': { source, mode: 'standard', base_branch: 'main', tracked: true, kind: 'feature' },
  'claim.taken': { acknowledged: [], takeover_of: null },
  'claim.released': { reason: 'manual' },
  activity: {},
  'stage.advanced': { to: 'build' },
  'report.recorded': { report },
  'evidence.recorded': { record: { kind: 'self_critique', cycle: 0, recorded_at: at, payload: {} } },
  'review.verdict': { cycle: 0, verdict: 'ship' },
  'run.recorded': { run },
  'commit.recorded': { commit: { sha: 'abc', message: 'm', at, cycle: 0 } },
  'pr.recorded': { pr: { url: 'u', number: 1, base: 'main', head: 'b', opened_at: at, threads: [] } },
  'pr.threads': { threads: [thread] },
  'answers.recorded': { answers: { q: 'a' } },
  'depends.set': { on: ['ABC-2'] },
  'doc.written': { name: 'spec', file: 'spec.md' },
  'field.set': { field: 'branch', value: 'feat/x' },
  'history.note': { text: 'hi' },
  'ledger.added': { entry },
  'ledger.updated': { patch: { status: 'closed' } },
};

function make(type: EventType, data: unknown, over: Record<string, unknown> = {}) {
  const isLedger = type.startsWith('ledger.');
  return {
    schema: 1, id: newEventId(new Date(at), actor), repo: 'o/r',
    unit: isLedger ? null : 'ABC-1', ...(isLedger ? { ledger: 'L-ABC123' } : {}),
    type, at, actor, data, ...over,
  };
}

describe('newEventId', () => {
  it('sorts lexically by time', () => {
    const a = newEventId(new Date('2026-12-14T12:44:01.233Z'), actor);
    const b = newEventId(new Date('2026-12-14T12:44:01.234Z'), actor);
    const c = newEventId(new Date('2027-01-01T00:00:00.000Z'), actor);
    expect(a.startsWith('20261214T124401233Z-')).toBe(true);
    expect([c, b, a].sort()).toEqual([a, b, c]);
    expect(a).toMatch(/^\d{8}T\d{9}Z-[0-9a-f]{6}-[0-9a-f]{4}$/);
  });
  it('ids from one ms differ', () => {
    const t = new Date(at);
    const ids = new Set(Array.from({ length: 50 }, () => newEventId(t, actor)));
    expect(ids.size).toBeGreaterThan(1);
  });
});

describe('newLedgerId', () => {
  it('matches the Crockford form', () => {
    for (let i = 0; i < 50; i++) expect(newLedgerId()).toMatch(/^L-[0-9A-HJKMNP-TV-Z]{6}$/);
    expect(newLedgerId(() => 'ABCDEF')).toBe('L-ABCDEF');
  });
});

describe('EventSchema', () => {
  it('doc.written rejects traversal paths', () => {
    for (const file of ['../x', '/abs', 'a/../b', 'a\\b', 'a\0b', 'a//b', '']) {
      expect(EventSchema.safeParse(make('doc.written', { name: 'plan.md', file })).success, file).toBe(false);
    }
    expect(EventSchema.safeParse(make('doc.written', { name: 'plan.md', file: 'docs/v1/reviews/cycle-1.json' })).success).toBe(true);
  });
  it('rejects unknown type', () => {
    expect(EventSchema.safeParse(make('activity', {}, { type: 'nope' })).success).toBe(false);
  });
  it('rejects wrong data for type', () => {
    expect(EventSchema.safeParse(make('stage.advanced', { to: 'nowhere' })).success).toBe(false);
    expect(EventSchema.safeParse(make('ledger.updated', { patch: {} })).success).toBe(false);
    expect(EventSchema.safeParse(make('field.set', { field: 'kind', value: 'x' })).success).toBe(false);
  });
  it('rejects schema 2 and bad unit/ledger addressing', () => {
    expect(EventSchema.safeParse(make('activity', {}, { schema: 2 })).success).toBe(false);
    expect(EventSchema.safeParse(make('activity', {}, { unit: null })).success).toBe(false);
    expect(EventSchema.safeParse(make('ledger.added', { entry }, { ledger: undefined })).success).toBe(false);
    expect(EventSchema.safeParse(make('ledger.added', { entry }, { unit: 'ABC-1' })).success).toBe(false);
  });
  it('accepts every type with a valid sample', () => {
    expect(Object.keys(samples).sort()).toEqual([...EVENT_TYPES].sort());
    for (const type of EVENT_TYPES) {
      const r = EventSchema.safeParse(make(type, samples[type]));
      expect(r.success, `${type}: ${JSON.stringify(r.error?.issues)}`).toBe(true);
    }
  });
  it('rejects an at that is not an ISO timestamp', () => {
    for (const bad of ['yesterday', '', '2026-12-14 12:44']) {
      expect(EventSchema.safeParse(make('activity', {}, { at: bad })).success, bad).toBe(false);
    }
  });
  it('accepts an ISO at with milliseconds', () => {
    expect(EventSchema.safeParse(make('activity', {}, { at: '2026-12-14T12:44:01.233Z' })).success).toBe(true);
  });
  it('field.set validates each variant', () => {
    const cases: Array<[string, unknown, unknown[]]> = [
      ['kind', 'bug', ['epic']],
      ['branch', 'SIT-1-x', [42]],
      ['source', { kind: 'ticket', ref: 'SIT-1', pinned: true }, [{ kind: 'email', ref: null, pinned: true }]],
      ['siblings', ['SIT-2'], ['SIT-2']],
      ['bot', { round: 0, status: 'idle', threads: [] }, [{ round: -1, status: 'idle', threads: [] }]],
      ['mode', 'thorough', ['']],
    ];
    for (const [field, valid, invalids] of cases) {
      expect(EventSchema.safeParse(make('field.set', { field, value: valid })).success, `${field} valid`).toBe(true);
      for (const value of invalids) {
        expect(EventSchema.safeParse(make('field.set', { field, value })).success, `${field} invalid`).toBe(false);
      }
    }
    expect(EventSchema.safeParse(make('field.set', { field: 'branch', value: null })).success).toBe(true);
  });
  it('rejects a ledger patch with only undefined values', () => {
    expect(EventSchema.safeParse(make('ledger.updated', { patch: { status: undefined } })).success).toBe(false);
  });
});

describe('event addressing ids', () => {
  it('rejects unit and ledger ids that are not safe path segments', () => {
    expect(EventSchema.safeParse(make('activity', {}, { unit: '../x' })).success).toBe(false);
    expect(EventSchema.safeParse(make('activity', {}, { unit: 'a/b' })).success).toBe(false);
    expect(EventSchema.safeParse(make('ledger.added', { entry }, { ledger: '..' })).success).toBe(false);
    expect(EventSchema.safeParse(make('activity', {}, { unit: 'SIT-42' })).success).toBe(true);
  });
});
