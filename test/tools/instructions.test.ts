import { describe, expect, it } from 'vitest';
import { dispatch, type ToolDef, type ToolResult } from '../../src/registry/tools.js';
import { execTool } from '../../src/tools/exec.js';
import { unitTool } from '../../src/tools/unit.js';
import { confirmationOf } from '../helpers/claims.js';
import { ada, bob, makeWorld, ok, startUnit } from '../helpers/world.js';

describe('an instruction carries the whole id (I4)', () => {
  const long = `LONG-${'x'.repeat(95)}`;
  const spaced = 'TWO  SPACES';

  async function told(id: string, tool: ToolDef, params: Record<string, unknown>, claimed: boolean): Promise<{ r: ToolResult; w: ReturnType<typeof makeWorld> }> {
    const w = makeWorld();
    await startUnit(w.as(ada), id);
    if (!claimed) await ok(unitTool, { action: 'release', id }, w.as(ada));
    return { r: await dispatch(tool, { id, ...params }, w.as(bob, 1)), w };
  }

  it.each([long, spaced])('needs_confirmation names %s in full, and the claim it gives works', async (id) => {
    const { r, w } = await told(id, unitTool, { action: 'report', stage: 'define', outcome: 'done', summary: 's' }, true);
    expect(r.text.split('```json')[0]).toContain(`with id ${id} and acknowledge`);
    expect(r.envelope.next[0]!.why).toContain(`claim ${id} with`);
    await ok(unitTool, { action: 'claim', id, acknowledge: confirmationOf(r).acknowledge }, w.as(bob, 1));
  });

  it.each([long, spaced])('claim_required names %s in full', async (id) => {
    const { r } = await told(id, execTool, { action: 'run', command: 'true' }, false);
    expect(r.text.split('```json')[0]).toContain(`with id ${id}, then`);
    expect(r.envelope.next[0]!.why).toContain(`claim ${id},`);
  });

  it('claim and release results name the id in full', async () => {
    const w = makeWorld();
    expect((await startUnit(w.as(ada), long)).text).toContain(long);
    expect((await ok(unitTool, { action: 'release', id: long }, w.as(ada, 1))).envelope.summary).toContain(long);
    expect((await ok(unitTool, { action: 'claim', id: long }, w.as(ada, 2))).envelope.summary).toContain(long);
  });
});
