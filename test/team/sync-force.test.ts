import { describe, expect, it, vi } from 'vitest';
import { EVENT_SCHEMA, newEventId, type HarnessEvent } from '../../src/store/events.js';
import { fetchThrottled, pushWithRetry, runSyncLoop } from '../../src/team/sync.js';
import { appendEvents } from '../helpers/store.js';
import { makeTeam } from '../helpers/team.js';

const calls = vi.hoisted(() => ({ git: [] as string[][] }));
vi.mock('node:child_process', async (orig) => {
  const real = await orig<typeof import('node:child_process')>();
  return {
    ...real,
    spawnSync: (...a: Parameters<typeof real.spawnSync>) => {
      if (a[0] === 'git' && Array.isArray(a[1])) calls.git.push([...(a[1] as string[])]);
      return real.spawnSync(...a);
    },
  };
});

const NS = 'github.com/acme/app';
const ev = (n: number, ms: number): HarnessEvent => {
  const actor = { email: `m${n}@example.test`, name: `M${n}`, agent: 's', machine: `m${n}` };
  const at = new Date(Date.UTC(2026, 11, 14, 10, 0, 0, ms));
  return { schema: EVENT_SCHEMA, id: newEventId(at, actor), repo: NS, unit: 'U-1', type: 'history.note', at: at.toISOString(), actor, data: { text: 'x' } };
};

describe('push', () => {
  it('never force-pushes', () => {
    const { machines: [a, b] } = makeTeam(2);
    calls.git = [];
    appendEvents(a!, [ev(1, 0)]);
    appendEvents(b!, [ev(2, 1)]);
    expect(pushWithRetry(a!).pushed).toBe(true);
    expect(pushWithRetry(b!).pushed).toBe(true); // rejected once, rebased, pushed
    appendEvents(a!, [ev(1, 2)]);
    expect(runSyncLoop(a!).ok).toBe(true);
    fetchThrottled(b!, { force: true });
    const pushes = calls.git.filter((args) => args.includes('push'));
    expect(pushes.length).toBeGreaterThanOrEqual(3);
    for (const args of pushes) {
      expect(args.some((x) => /^(--force|-f|--force-with-lease|--force-if-includes|--mirror|--delete|-d)(=|$)/.test(x)), args.join(' ')).toBe(false);
      expect(args.some((x) => x.startsWith('+') || x.startsWith(':')), args.join(' ')).toBe(false);
    }
    // never a merge commit either: integration is a fast-forward or a rebase
    expect(calls.git.filter((args) => args.includes('merge') && !args.includes('--ff-only') && !args.includes('--is-ancestor'))).toEqual([]);
  });
});
