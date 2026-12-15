import { expect } from 'vitest';
import { dispatch, type ToolContext, type ToolDef, type ToolResult } from '../../src/registry/tools.js';
import { ensureStore, eventsDir, readEvents } from '../../src/store/log.js';
import { EVENT_SCHEMA, newEventId, type EventType, type HarnessEvent } from '../../src/store/events.js';
import { namespaceFor } from '../../src/store/units.js';
import type { Actor } from '../../src/team/identity.js';
import { unitTool } from '../../src/tools/unit.js';
import { confirmationOf } from './claims.js';
import { makeCtx } from './ctx.js';
import { makeRepo, runGit } from './git.js';
import { appendEvents } from './store.js';

export const T0 = Date.parse('2026-09-04T10:00:00.000Z');
export const ada: Actor = { email: 'ada@example.com', name: 'Ada', agent: 'ada-session-1', machine: 'm1' };
export const bob: Actor = { email: 'bob@example.com', name: 'Bob', agent: 'bob-session-1', machine: 'm2' };
export const carol: Actor = { email: 'carol@example.com', name: 'Carol', agent: 'carol-session-1', machine: 'm3' };

/** A checkout plus a way to act in it as someone, `min` minutes after T0. */
export function makeWorld(files: Record<string, string> = { 'README.md': 'x\n' }, opts: { under?: string; remote?: boolean } = {}) {
  const repo = makeRepo(files, opts);
  const base = makeCtx({ cwd: repo });
  const ns = namespaceFor(repo);
  const as = (actor: Actor, min = 0): ToolContext => ({ ...base, actor, now: () => new Date(T0 + min * 60_000) });
  const events = (id: string) => readEvents(base.vault, eventsDir(base.vault, ns, id)).events;
  const head = () => runGit(['rev-parse', 'HEAD'], base.vault);
  /** An event as a teammate's sync would deliver it, around every check of this engine. */
  const inject = (unit: string, type: EventType, data: unknown, actor: Actor = bob): HarnessEvent => {
    const at = new Date(T0 + 30_000);
    const event: HarnessEvent = { schema: EVENT_SCHEMA, id: newEventId(at, actor), repo: ns, unit, type, at: at.toISOString(), actor, data };
    ensureStore(base.vault);
    appendEvents(base.vault, [event]);
    return event;
  };
  return { repo, base, ns, as, events, head, inject };
}

export async function ok(tool: ToolDef, params: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const r = await dispatch(tool, params, ctx);
  expect(r.envelope.ok, r.text).toBe(true);
  return r;
}

export const startUnit = (ctx: ToolContext, id = 'CL-1', more: Record<string, unknown> = {}): Promise<ToolResult> =>
  ok(unitTool, { action: 'start', source: 'ticket', ref: id, ...more }, ctx);

/** Take a unit over as a user who said yes to the warnings. */
export async function takeOver(ctx: ToolContext, id = 'CL-1'): Promise<void> {
  const asked = await dispatch(unitTool, { action: 'claim', id }, ctx);
  if (!asked.envelope.ok) await ok(unitTool, { action: 'claim', id, acknowledge: confirmationOf(asked).acknowledge }, ctx);
}
