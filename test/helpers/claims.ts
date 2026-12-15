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
 * Start one more unit as an agent that already holds one: expect exactly the
 * multiple_claims warning, then repeat with its token as a user who said yes.
 */
export async function startAnother(ctx: ToolContext, params: Record<string, unknown>): Promise<ToolResult> {
  const asked = confirmationOf(await dispatch(unitTool, { action: 'start', ...params }, ctx));
  expect(asked.warnings.map((w) => w.code)).toEqual(['multiple_claims']);
  const started = await dispatch(unitTool, { action: 'start', ...params, acknowledge: asked.acknowledge }, ctx);
  expect(started.envelope.ok, started.text).toBe(true);
  return started;
}
