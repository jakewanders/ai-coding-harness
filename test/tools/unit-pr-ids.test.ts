import { describe, expect, it } from 'vitest';
import { dispatch } from '../../src/registry/tools.js';
import { unitTool } from '../../src/tools/unit.js';
import { confirmationOf } from '../helpers/claims.js';
import { ada, bob, makeWorld, ok } from '../helpers/world.js';

describe('merge request shorthand names the same unit as its url', () => {
  it('two people starting one merge request by shorthand and by url get the claim warning', async () => {
    const w = makeWorld();
    const first = await ok(unitTool, { action: 'start', source: 'pr', ref: '!7' }, w.as(ada));
    expect(first.envelope.data).toMatchObject({ id: 'pr-7' });
    const second = await dispatch(unitTool, { action: 'start', source: 'pr', ref: 'https://gitlab.example.test/acme/web/-/merge_requests/7' }, w.as(bob, 1));
    const asked = confirmationOf(second);
    expect(asked.id).toBe('pr-7');
    expect(asked.warnings.map((w) => w.code)).toContain('claimed_by_other');
  });

  it('two merge requests started with the same text get two units', async () => {
    const w = makeWorld();
    const a = await ok(unitTool, { action: 'start', source: 'pr', ref: '!7', text: 'Bump dependencies' }, w.as(ada));
    const b = await ok(unitTool, { action: 'start', source: 'pr', ref: '!8', text: 'Bump dependencies' }, w.as(bob, 1));
    expect(a.envelope.data).toMatchObject({ id: 'pr-7' });
    expect(b.envelope.data).toMatchObject({ id: 'pr-8' });
    expect(b.text).not.toMatch(/already exists/);
  });

  it('two refs with no number and the same text get two units', async () => {
    const w = makeWorld();
    const a = await ok(unitTool, { action: 'start', source: 'pr', ref: 'feature/a', text: 'Bump dependencies' }, w.as(ada));
    const b = await ok(unitTool, { action: 'start', source: 'pr', ref: 'feature/b', text: 'Bump dependencies' }, w.as(bob, 1));
    expect((a.envelope.data as { id: string }).id).not.toBe((b.envelope.data as { id: string }).id);
  });
});
