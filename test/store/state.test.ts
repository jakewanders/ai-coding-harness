import { describe, expect, it } from 'vitest';
import { STATE_SCHEMA, createState } from '../../src/store/state.js';

function init() {
  return {
    id: 'ABC-1',
    repo: 'local/proj',
    tracked: true,
    source: { kind: 'ticket' as const, ref: 'ABC-1', pinned: false },
    mode: 'thorough',
    base_branch: 'main',
  };
}

describe('createState', () => {
  it('starts at define, cycle 0, challenge not passed, with empty collections', () => {
    const s = createState(init());
    expect(s.schema).toBe(STATE_SCHEMA);
    expect(s.stage).toBe('define');
    expect(s.cycle).toBe(0);
    expect(s.challenge_passed).toBe(false);
    expect(s.kind).toBe('unknown');
    expect(s.worktree).toBeNull();
    expect(s.branch).toBeNull();
    expect(s.pr).toBeNull();
    expect(s.evidence).toEqual([]);
    expect(s.commits).toEqual([]);
    expect(s.runs).toEqual([]);
    expect(s.timers).toEqual([]);
    expect(s.answers).toEqual({});
    expect(s.created_at).toBe(s.updated_at);
    expect(() => new Date(s.created_at).toISOString()).not.toThrow();
  });
});
