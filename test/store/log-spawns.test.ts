import { describe, expect, it, vi } from 'vitest';
import { EVENT_SCHEMA, newEventId, type HarnessEvent } from '../../src/store/events.js';
import { ensureStore, readNamespaceEvents } from '../../src/store/log.js';
import { makeTmpDir } from '../helpers/tmp.js';
import { appendEvents } from '../helpers/store.js';

const calls = vi.hoisted(() => ({ n: 0 }));
vi.mock('node:child_process', async (orig) => {
  const real = await orig<typeof import('node:child_process')>();
  return { ...real, spawnSync: (...a: Parameters<typeof real.spawnSync>) => { calls.n += 1; return real.spawnSync(...a); } };
});

const NS = 'github.com/acme/app';
const actor = { email: 'a@x.io', name: 'Ada', agent: 's1', machine: 'm1' };

function store(unitCount: number): string {
  const root = makeTmpDir('log-spawn');
  ensureStore(root);
  for (let i = 0; i < unitCount; i++) {
    const at = new Date(Date.UTC(2026, 11, 14, 9, 0, i));
    const e: HarnessEvent = { schema: EVENT_SCHEMA, id: newEventId(at, actor), repo: NS, unit: `U-${i}`, type: 'history.note', at: at.toISOString(), actor, data: { text: 'x' } };
    appendEvents(root, [e]);
  }
  return root;
}

function spawnsFor(unitCount: number): number {
  const root = store(unitCount);
  calls.n = 0;
  expect(readNamespaceEvents(root, NS).size).toBe(unitCount);
  return calls.n;
}

describe('readNamespaceEvents spawn count', () => {
  it('does not grow with the number of units', () => {
    const few = spawnsFor(2);
    const many = spawnsFor(12);
    expect(few).toBeGreaterThan(0);
    expect(many).toBe(few);
  });
});
