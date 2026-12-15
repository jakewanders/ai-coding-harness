import { describe, expect, it } from 'vitest';
import { dispatch } from '../../src/registry/tools.js';
import { unitTool } from '../../src/tools/unit.js';
import { confirmationOf } from '../helpers/claims.js';
import { moveTo, stateOf } from '../helpers/units.js';
import { ada, bob, makeWorld, ok, startUnit } from '../helpers/world.js';

const depend = (id: string, on: string[], acknowledge?: string) => ({ action: 'depend', id, on, ...(acknowledge ? { acknowledge } : {}) });

describe('unit depend waits for confirmation on unfinished work (R62)', () => {
  it('asks when a new dependency is unfinished, writing nothing, then records it and the codes with the token', async () => {
    const w = makeWorld();
    const ctx = w.as(ada);
    await startUnit(ctx);
    const head = w.head();
    const asked = await dispatch(unitTool, depend('CL-1', ['CL-0']), ctx);
    const c = confirmationOf(asked);
    expect(c.id).toBe('CL-1');
    expect(c.warnings).toEqual([expect.objectContaining({ code: 'depends_unfinished', units: ['CL-0'] })]);
    expect(c.warnings[0]!.message).toContain('CL-0, which has not been started');
    expect(asked.text).toContain('Ask the user before continuing:');
    expect(asked.text).toContain(`repeat unit depend with acknowledge "${c.acknowledge}"`);
    expect(asked.envelope.next[0]).toMatchObject({ tool: 'unit', action: 'depend' });
    expect(w.head()).toBe(head);
    expect(stateOf(ctx, 'CL-1').depends ?? []).toEqual([]);

    const wrong = await dispatch(unitTool, depend('CL-1', ['CL-0'], 'nope'), ctx);
    expect(confirmationOf(wrong).acknowledge).toBe(c.acknowledge);
    expect(w.head()).toBe(head);

    const r = await ok(unitTool, depend('CL-1', ['CL-0'], c.acknowledge), ctx);
    expect(r.envelope.data).toMatchObject({ depends: ['CL-0'] });
    expect(stateOf(ctx, 'CL-1').depends).toEqual(['CL-0']);
    const set = w.events('CL-1').filter((e) => e.type === 'depends.set').at(-1)!;
    expect(set.data).toEqual({ on: ['CL-0'], acknowledged: ['depends_unfinished'] });
  });

  it('does not ask when every new dependency is done', async () => {
    const w = makeWorld();
    const ctx = w.as(ada);
    await startUnit(ctx, 'CL-0');
    moveTo(ctx, 'CL-0', 'wrap_up');
    await ok(unitTool, { action: 'report', id: 'CL-0', stage: 'wrap_up', outcome: 'done', summary: 'shipped' }, ctx);
    await startUnit(ctx);
    await ok(unitTool, depend('CL-1', ['CL-0']), ctx);
    const set = w.events('CL-1').filter((e) => e.type === 'depends.set').at(-1)!;
    expect(set.data).toEqual({ on: ['CL-0'] });
  });

  it('asks only about the new ones: an unfinished dependency already recorded does not ask again', async () => {
    const w = makeWorld();
    const ctx = w.as(ada);
    await startUnit(ctx);
    const first = confirmationOf(await dispatch(unitTool, depend('CL-1', ['CL-8']), ctx));
    await ok(unitTool, depend('CL-1', ['CL-8'], first.acknowledge), ctx);
    await ok(unitTool, depend('CL-1', ['CL-8']), ctx);
    const more = confirmationOf(await dispatch(unitTool, depend('CL-1', ['CL-8', 'CL-9']), ctx));
    expect(more.warnings.map((x) => x.units)).toEqual([['CL-9']]);
    expect(more.acknowledge).not.toBe(first.acknowledge);
    await ok(unitTool, depend('CL-1', ['CL-8', 'CL-9'], more.acknowledge), ctx);
    expect(stateOf(ctx, 'CL-1').depends).toEqual(['CL-8', 'CL-9']);
    await ok(unitTool, depend('CL-1', []), ctx);
    expect(stateOf(ctx, 'CL-1').depends).toEqual([]);
  });

  it('the token is the depending agent\'s alone', async () => {
    const w = makeWorld();
    await startUnit(w.as(ada));
    const asked = confirmationOf(await dispatch(unitTool, depend('CL-1', ['CL-0']), w.as(ada)));
    const r = await dispatch(unitTool, depend('CL-1', ['CL-0'], asked.acknowledge), w.as(bob, 1));
    expect(r.envelope.ok).toBe(false);
    expect(stateOf(w.as(ada), 'CL-1').depends ?? []).toEqual([]);
  });
});
