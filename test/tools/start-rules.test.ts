import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dispatch, type ToolContext, type ToolResult } from '../../src/registry/tools.js';
import { startUnitId, syntheticId } from '../../src/store/ids.js';
import { createUnit } from '../../src/store/units.js';
import { unitTool } from '../../src/tools/unit.js';
import { moveTo, stateOf } from '../helpers/units.js';
import { ada, bob, makeWorld, ok } from '../helpers/world.js';

type Params = Record<string, unknown>;
const begin = (params: Params, ctx: ToolContext): Promise<ToolResult> => dispatch(unitTool, { action: 'start', ...params }, ctx);

function expectRefused(r: ToolResult, id: string, why: RegExp): void {
  expect(r.envelope.ok, r.text).toBe(false);
  expect(r.envelope.summary).not.toBe('needs_confirmation');
  expect(r.text).toMatch(why);
  expect(r.text).toContain(`\`unit claim\` with id ${id}`);
  expect(r.text).toContain('explicit id');
  expect(r.envelope.next).toEqual([expect.objectContaining({ tool: 'unit', action: 'claim' })]);
}

async function finish(ctx: ToolContext, id: string): Promise<void> {
  moveTo(ctx, id, 'wrap_up');
  await ok(unitTool, { action: 'report', id, stage: 'wrap_up', outcome: 'done', summary: 'shipped' }, ctx);
}

afterEach(() => void vi.restoreAllMocks());

describe('start with nothing to derive an id from (I3 a)', () => {
  it.each([
    { source: 'conversation' },
    { source: 'conversation', text: '  \n' },
    { source: 'text', text: '' },
    { source: 'url', ref: ' ' },
    { source: 'pr' },
    { source: 'ticket', ref: '  ' },
  ] as const)('refuses %j and writes nothing', async (params) => {
    const w = makeWorld();
    expect(startUnitId(params)).toBeNull();
    const r = await begin({ ...params }, w.as(ada));
    expect(r.envelope.ok).toBe(false);
    expect(r.envelope.summary).toMatch(params.source === 'ticket' ? /ref \(the ticket key\)/ : /text, ref or id/);
    expect(fs.existsSync(path.join(w.base.vault, '.git'))).toBe(false);
  });

  it('blank text falls back to the ref', () => {
    expect(startUnitId({ source: 'conversation', text: ' ', ref: 'the call' })).toBe(syntheticId('the call'));
  });

  it('an explicit id needs neither text nor ref', async () => {
    const w = makeWorld();
    expect((await begin({ source: 'conversation', id: 'TALK-1' }, w.as(ada))).envelope.ok).toBe(true);
  });
});

describe('start on a derived id with other content (I3 b)', () => {
  it('a changed file is refused, not merged', async () => {
    const w = makeWorld();
    const ref = path.join(w.repo, 'TASK.md');
    fs.writeFileSync(ref, 'first task');
    const { id } = (await ok(unitTool, { action: 'start', source: 'file', ref }, w.as(ada))).envelope.data as { id: string };
    expect((await begin({ source: 'file', ref }, w.as(ada, 1))).envelope.data).toMatchObject({ id, existing: true });
    fs.writeFileSync(ref, 'second, different task');
    const head = w.head();
    expectRefused(await begin({ source: 'file', ref }, w.as(ada, 2)), id, /different source/);
    expectRefused(await begin({ source: 'file', ref }, w.as(bob, 2)), id, /different source/);
    expect(w.head()).toBe(head);
    expect(stateOf(w.as(ada), id).claim?.email).toBe(ada.email);
  });

  it('other text for one pull request is refused; the same text, or none, is a claim attempt', async () => {
    const w = makeWorld();
    await ok(unitTool, { action: 'start', source: 'pr', ref: '#7', text: 'review A' }, w.as(ada));
    expectRefused(await begin({ source: 'pr', ref: '#7', text: 'review B' }, w.as(ada, 1)), 'pr-7', /different source/);
    for (const more of [{ text: 'review A' }, {}]) {
      expect((await begin({ source: 'pr', ref: '#7', ...more }, w.as(ada, 2))).envelope.data).toMatchObject({ id: 'pr-7', existing: true });
    }
  });

  it('content given for a unit that has none pinned is refused', async () => {
    const w = makeWorld();
    await ok(unitTool, { action: 'start', source: 'pr', ref: '#7' }, w.as(ada));
    expectRefused(await begin({ source: 'pr', ref: '#7', text: 'anything' }, w.as(ada, 1)), 'pr-7', /different source/);
  });

  it('a ticket key and an explicit id stay claim attempts', async () => {
    for (const params of [{ source: 'ticket', ref: 'CL-1' }, { source: 'text', id: 'OWN-1' }]) {
      const w = makeWorld();
      await ok(unitTool, { action: 'start', ...params, text: 'one' }, w.as(ada));
      expect((await begin({ ...params, text: 'two' }, w.as(ada, 1))).envelope.data).toMatchObject({ existing: true });
    }
  });

  it('a unit created after the first look is compared under the lock', async () => {
    const w = makeWorld();
    const ref = path.join(w.repo, 'TASK.md');
    fs.writeFileSync(ref, 'my task');
    const id = syntheticId(ref);
    const read = fs.readFileSync.bind(fs);
    let raced = false;
    vi.spyOn(fs, 'readFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, options?: never) => {
      if (file === ref && !raced) {
        raced = true;
        const created = { source: { kind: 'file' as const, ref, pinned: true }, mode: 'thorough', base_branch: 'main', tracked: false, kind: 'unknown' as const };
        createUnit(w.as(bob), w.ns, id, created, 'their task');
      }
      return read(file, options);
    }) as typeof fs.readFileSync);
    expectRefused(await begin({ source: 'file', ref }, w.as(ada, 1)), id, /different source/);
    expect(stateOf(w.as(ada), id).claim?.email).toBe(bob.email);
  });
});

describe('start of a finished unit (I3 c)', () => {
  it.each([
    ['a ticket key', { source: 'ticket', ref: 'CL-1' }, 'CL-1'],
    ['an explicit id', { source: 'text', id: 'OWN-1', text: 'x' }, 'OWN-1'],
    ['a derived id', { source: 'pr', ref: '#9' }, 'pr-9'],
  ] as const)('refuses %s, and unit claim works instead', async (_name, params, id) => {
    const w = makeWorld();
    await ok(unitTool, { action: 'start', ...params }, w.as(ada));
    await finish(w.as(ada, 1), id);
    const head = w.head();
    for (const actor of [ada, bob]) expectRefused(await begin({ ...params }, w.as(actor, 2)), id, /finished/);
    expect(w.head()).toBe(head);
    expect(stateOf(w.as(ada), id).claim).toBeNull();
    await ok(unitTool, { action: 'claim', id }, w.as(ada, 3));
    expectRefused(await begin({ ...params }, w.as(ada, 4)), id, /finished/);
  });
});
