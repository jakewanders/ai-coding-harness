import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULTS } from '../../src/config/defaults.js';
import { UnknownModeError, resolveMode } from '../../src/modes.js';
import { dispatch } from '../../src/registry/tools.js';
import { EVENT_SCHEMA, newEventId } from '../../src/store/events.js';
import { createUnit, loadUnit, record } from '../../src/store/units.js';
import { renderReplies } from '../../src/text/replies.js';
import { unitTool } from '../../src/tools/unit.js';
import { confirmationOf } from '../helpers/claims.js';
import { runGit } from '../helpers/git.js';
import { stateOf } from '../helpers/units.js';
import { T0, ada, bob, carol, makeWorld, ok, startUnit } from '../helpers/world.js';

type World = ReturnType<typeof makeWorld>;

/** Commit a file at any path under the namespace, the way a synced commit from a teammate could. */
function commitRaw(w: World, rel: string, content: string): void {
  const file = path.join(w.base.vault, w.ns, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  runGit(['add', '-A'], w.base.vault);
  runGit(['commit', '-q', '-m', 'synced'], w.base.vault);
}

function createdFile(w: World, unit: string): { name: string; content: string } {
  const at = new Date(T0);
  const id = newEventId(at, carol);
  const data = { source: { kind: 'ticket', ref: null, pinned: false }, mode: 'thorough', base_branch: 'main', tracked: true, kind: 'unknown' };
  return { name: `${id}.json`, content: JSON.stringify({ schema: EVENT_SCHEMA, id, repo: w.ns, unit, type: 'unit.created', at: at.toISOString(), actor: carol, data }) };
}

describe('unit ids (C1)', () => {
  const bad = [
    ['a newline', 'BAD\n1'],
    ['a trailing newline', 'ABC-1\n'],
    ['a leading space', ' ABC-1'],
    ['a trailing space', 'ABC-1 '],
    ['a format character', 'ABC\u202e-1'],
    ['a line separator', 'ABC\u2028-1'],
    ['a paragraph separator', 'ABC\u2029-1'],
    ['a lone surrogate', 'ABC\ud800-1'],
    ['more than 100 characters', 'A'.repeat(101)],
  ] as const;

  it.each(bad)('start, depend, check and the store refuse an id with %s, writing nothing', async (_name, id) => {
    const w = makeWorld();
    await startUnit(w.as(ada));
    const head = w.head();
    for (const params of [
      { action: 'start', source: 'ticket', ref: id },
      { action: 'start', source: 'text', text: 'x', id },
      { action: 'depend', id: 'CL-1', on: [id] },
      { action: 'check', id },
    ]) {
      const r = await dispatch(unitTool, params, w.as(params.action === 'start' ? bob : ada, 1));
      expect(r.envelope.ok, params.action).toBe(false);
      expect(r.envelope.summary, params.action).toMatch(/invalid unit id/);
      expect(r.envelope.summary).not.toMatch(/[\n\u202e\u2028\u2029]/);
    }
    const created = { source: { kind: 'text' as const, ref: null, pinned: false }, mode: 'thorough', base_branch: 'main', tracked: true, kind: 'unknown' as const };
    expect(() => createUnit(w.as(bob), w.ns, id, created, null)).toThrow(/invalid unit id/);
    expect(w.head()).toBe(head);
  });

  it('accepts an id of 100 characters', async () => {
    const w = makeWorld();
    await startUnit(w.as(ada), 'A'.repeat(100));
    expect(stateOf(w.as(ada), 'A'.repeat(100)).claim?.email).toBe(ada.email);
  });

  it.each(['BAD\n1', 'ABC-1\n', '"HELD-1"', 'HELD-1 ', 'tab\there'])('a committed unit path %j leaves every other unit readable and exclusive', async (dir) => {
    const w = makeWorld();
    await startUnit(w.as(ada), 'HELD-1');
    await ok(unitTool, { action: 'release', id: 'HELD-1' }, w.as(ada));
    const { name, content } = createdFile(w, dir);
    commitRaw(w, `units/${dir}/events/${name}`, content);
    await ok(unitTool, { action: 'claim', id: 'HELD-1' }, w.as(ada));

    expect((await ok(unitTool, { action: 'check', id: 'HELD-1' }, w.as(bob, 1))).envelope.data).toMatchObject({ exists: true, warnings: [{ code: 'claimed_by_other' }] });
    for (const params of [{ action: 'claim', id: 'HELD-1' }, { action: 'start', source: 'ticket', ref: 'HELD-1' }]) {
      const asked = confirmationOf(await dispatch(unitTool, params, w.as(bob, 1)));
      expect(asked.warnings.map((x) => x.code)).toEqual(['claimed_by_other']);
    }
    await startUnit(w.as(bob, 1), 'NEXT-1');
    confirmationOf(await dispatch(unitTool, { action: 'start', source: 'ticket', ref: 'NEXT-1' }, w.as(carol, 1)));
    expect(stateOf(w.as(ada), 'HELD-1').claim?.email).toBe(ada.email);
  });
});

describe('a bad event or unit stays its own problem (I5)', () => {
  const report = (stage: string) => ({ report: { stage, cycle: 0, outcome: 'done', summary: 's', questions: [], artifacts: {}, at: new Date(T0).toISOString() } });

  it.each(['toString', '__proto__', 'constructor', 'hasOwnProperty'])('a report for stage %s stops no start, claim or check', async (stage) => {
    const w = makeWorld();
    await startUnit(w.as(ada));
    await ok(unitTool, { action: 'report', id: 'CL-1', stage: 'define', outcome: 'done', summary: 's' }, w.as(ada));
    w.inject('CL-1', 'report.recorded', report(stage));
    await startUnit(w.as(bob, 1), 'OTHER-1');
    confirmationOf(await dispatch(unitTool, { action: 'claim', id: 'CL-1' }, w.as(carol, 1)));
    expect(stateOf(w.as(ada), 'CL-1').claim?.email).toBe(ada.email);
  });

  it('an event that makes replay throw is skipped, and the unit keeps its claim', async () => {
    const w = makeWorld();
    await startUnit(w.as(ada));
    const at = new Date(T0 + 1000);
    const id = newEventId(at, bob);
    const depth = 200_000; // parses, but is too deep to copy
    const envelope = JSON.stringify({
      schema: EVENT_SCHEMA, id, repo: w.ns, unit: 'CL-1', type: 'evidence.recorded', at: at.toISOString(), actor: bob,
      data: { record: { kind: 'pii', cycle: 0, recorded_at: at.toISOString(), payload: 'DEEP' } },
    });
    commitRaw(w, `units/CL-1/events/${id}.json`, envelope.replace('"DEEP"', '['.repeat(depth) + ']'.repeat(depth)));

    await startUnit(w.as(bob, 1), 'OTHER-1');
    confirmationOf(await dispatch(unitTool, { action: 'claim', id: 'CL-1' }, w.as(carol, 1)));
    expect(loadUnit(w.as(ada), 'CL-1', { materialize: false })!.notes?.skipped).toHaveLength(1);
  });

  it.each([
    ['a file this version cannot read', '{"schema": 2}'],
    ['no readable unit.created', null],
  ])('a unit with %s never looks free or creatable, and breaks no other', async (_name, raw) => {
    const w = makeWorld();
    await startUnit(w.as(ada));
    await ok(unitTool, { action: 'release', id: 'CL-1' }, w.as(ada));
    if (raw) commitRaw(w, 'units/LOST-1/events/one.json', raw);
    else w.inject('LOST-1', 'history.note', { text: 'orphan' });
    const head = w.head();
    for (const params of [{ action: 'start', source: 'ticket', ref: 'LOST-1' }, { action: 'check', id: 'LOST-1' }, { action: 'claim', id: 'LOST-1' }]) {
      const r = await dispatch(unitTool, params, w.as(bob, 1));
      expect(r.envelope.ok, params.action).toBe(false);
      expect(r.envelope.summary, params.action).toMatch(/cannot be read/);
    }
    expect(w.head()).toBe(head);
    await startUnit(w.as(bob, 1), 'OTHER-1');
  });

  it('a mode or a thread id named like an Object member is only a name', () => {
    expect(() => resolveMode('toString', { ...DEFAULTS, modes: {} })).toThrow(UnknownModeError);
    expect(renderReplies([{ id: 'constructor', author: 'r', body: 'why?', resolved: false }], {})).toContain('<draft your reply here>');
  });
});
