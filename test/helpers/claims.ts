import { expect } from 'vitest';
import { dispatch, type ToolContext, type ToolResult } from '../../src/registry/tools.js';
import { unitTool } from '../../src/tools/unit.js';

/** What a needs_confirmation response carries. */
export interface Confirmation {
  id: string;
  warnings: Array<{ code: string; message: string; units: string[] }>;
  acknowledge: string;
}

/** The data of a needs_confirmation response; fails the test on any other response. */
export function confirmationOf(r: ToolResult): Confirmation {
  expect(r.envelope, r.text).toMatchObject({ ok: false, summary: 'needs_confirmation' });
  return r.envelope.data as Confirmation;
}

/**
 * Start one more unit as an agent that already holds one: it starts at once and names the other claims for
 * information only (R63: multiple_claims never asks).
 */
export async function startAnother(ctx: ToolContext, params: Record<string, unknown>): Promise<ToolResult> {
  const started = await dispatch(unitTool, { action: 'start', ...params }, ctx);
  expect(started.envelope.ok, started.text).toBe(true);
  expect((started.envelope.data as { warnings: Array<{ code: string }> }).warnings.map((w) => w.code)).toEqual(['multiple_claims']);
  expect(started.text).toMatch(/For information:\n- This agent already holds /);
  return started;
}

/**
 * Set a unit's dependencies as a user who said yes (R62): an unfinished new one asks first with depends_unfinished,
 * then the call repeats with the token.
 */
export async function dependAcked(ctx: ToolContext, id: string, on: string[]): Promise<ToolResult> {
  const asked = confirmationOf(await dispatch(unitTool, { action: 'depend', id, on }, ctx));
  expect(asked.warnings.map((w) => w.code)).toEqual(['depends_unfinished']);
  const set = await dispatch(unitTool, { action: 'depend', id, on, acknowledge: asked.acknowledge }, ctx);
  expect(set.envelope.ok, set.text).toBe(true);
  return set;
}
