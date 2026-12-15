import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { HeaderSchema } from '../../src/contracts/header.js';
import { STAGES } from '../../src/registry/stages.js';
import { safeText } from '../../src/text/safe.js';
import { DEFAULTS } from '../../src/config/defaults.js';
import { UnknownModeError, resolveMode } from '../../src/modes.js';
import { dispatch } from '../../src/registry/tools.js';
import { EVENT_SCHEMA, newEventId, newLedgerId } from '../../src/store/events.js';
import { startUnitId } from '../../src/store/ids.js';
import { isSafeId, isSafeNamespace } from '../../src/store/local.js';
import { ensureStore, eventsDir, readEvents, readNamespaceEvents } from '../../src/store/log.js';
import { createUnit, listUnitIds, loadUnit, record } from '../../src/store/units.js';
import { loadTeamView } from '../../src/team/view.js';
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
    ['a space inside', 'my unit'],
    ['a letter outside ASCII', '\u00c4B-1'],
    ['a decomposed letter', 'CAFE\u0301-1'],
    ['a hash', 'PR#12'],
    ['a leading dot', '.AB-1'],
    ['a leading dash', '-AB-1'],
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

  it('the start refusal states the rule and suggests an explicit id', async () => {
    const r = await dispatch(unitTool, { action: 'start', source: 'ticket', ref: 'PR#12' }, makeWorld().as(ada));
    expect(r.envelope.summary).toContain('letters, digits, dots, underscores and hyphens');
    expect(r.envelope.summary).toMatch(/explicit id/);
  });

  it('every id the engine derives is one, and namespace segments keep their own rule', () => {
    const derived = [
      startUnitId({ source: 'pr', ref: 'https://x.test/acme/app/pull/12' }),
      startUnitId({ source: 'pr', ref: '#7' }),
      startUnitId({ source: 'text', text: 'Gr\u00f6\u00dfe \u2028 #1' }),
      startUnitId({ source: 'url', ref: 'https://x.test/a b' }),
      newLedgerId(),
    ];
    for (const id of derived) expect(isSafeId(id!), id!).toBe(true);
    // R57: a namespace segment is ASCII letters, digits, `.`, `_` and `-`, not starting with a dot.
    expect(isSafeNamespace('github.com/Acme/caf\u00e9 app~2')).toBe(false);
    expect(isSafeNamespace('github.com/Acme/cafe-app-2')).toBe(true);
  });

  it.each(['CAFE\u0301-1', '\u00c4B-1', 'my unit', 'PR#12'])('a committed unit %j is skipped alike by both read paths', async (id) => {
    const w = makeWorld();
    await startUnit(w.as(ada));
    const { name, content } = createdFile(w, id);
    const root = w.base.vault;
    const blob = spawnSync('git', ['hash-object', '-w', '--stdin'], { cwd: root, input: content, encoding: 'utf8' }).stdout.trim();
    // As the bytes a sync delivers: adding the file would let macOS recompose the name.
    const entry = `100644 ${blob}\t${w.ns}/units/${id}/events/${name}\0`;
    expect(spawnSync('git', ['-c', 'core.precomposeunicode=false', 'update-index', '-z', '--index-info'], { cwd: root, input: entry }).status).toBe(0);
    runGit(['commit', '-q', '-m', 'synced'], root);

    const bob1 = w.as(bob, 1);
    expect(readNamespaceEvents(root, w.ns).get(id)?.events ?? []).toEqual([]);
    expect(readEvents(root, eventsDir(root, w.ns, id)).events).toEqual([]);
    expect(loadUnit(bob1, id)).toBeNull();
    expect([...loadTeamView(bob1).units.keys()]).toEqual(['CL-1']);
    expect(listUnitIds(root, w.ns)).toEqual(['CL-1']);
    const head = w.head();
    for (const params of [{ action: 'start', source: 'ticket', ref: id }, { action: 'claim', id }]) {
      expect((await dispatch(unitTool, params, bob1)).envelope.ok, params.action).toBe(false);
    }
    expect(w.head()).toBe(head);
    await startUnit(bob1, 'NEXT-1');
  });

  it.each(['abc-9', 'Abc-9'])('start refuses %s beside ABC-9 and names the existing id', async (id) => {
    const w = makeWorld();
    await startUnit(w.as(ada), 'ABC-9');
    const head = w.head();
    for (const actor of [ada, bob]) {
      const r = await dispatch(unitTool, { action: 'start', source: 'ticket', ref: id }, w.as(actor, 1));
      expect(r.envelope.ok).toBe(false);
      expect(r.envelope.summary).toMatch(/only by (letter )?case.*ABC-9/);
    }
    expect(w.head()).toBe(head);
    expect(runGit(['status', '--porcelain'], w.base.vault)).toBe('');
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

describe('a teammate\'s scalars in a brief (I7)', () => {
  const payload = (tag: string) => `${tag}\n\`\`\`\n# INJECTED ${tag}\u202e\u0007 ${'M'.repeat(3000)}`;

  /**
   * A synced unit whose mode, base branch and pr are what `value` makes of the payloads. Its repo stays the
   * namespace it is stored under: since R69 an event naming any other repo is not replayed (see the next test).
   */
  function synced(w: World, unit: string, value: (tag: string, max: number) => string): void {
    const { name, content } = createdFile(w, unit);
    const event = JSON.parse(content);
    Object.assign(event.data, { mode: value('mode', 100), base_branch: value('base', 255) });
    commitRaw(w, `units/${unit}/events/${name}`, JSON.stringify(event));
    const pr = { url: value('url', 500), number: 5, base: value('into', 255), head: value('from', 255), opened_at: new Date(T0).toISOString(), threads: [] };
    w.inject(unit, 'pr.recorded', { pr });
  }

  it.each(STAGES.map((s) => s.name))('the whole %s brief is the one cleaned and capped values give', async (stage) => {
    const w = makeWorld();
    ensureStore(w.base.vault);
    synced(w, 'EVIL-1', payload);
    synced(w, 'SAFE-1', (tag, max) => safeText(payload(tag), max));
    const brief = async (id: string) => (await ok(unitTool, { action: 'brief', id, stage }, w.as(ada, 1))).text;
    const evil = await brief('EVIL-1');
    expect(evil).toBe((await brief('SAFE-1')).split('SAFE-1').join('EVIL-1'));
    expect(evil).not.toMatch(/^ *# INJECTED|[\u202e\u0007]|M{501}/m);
    const header = HeaderSchema.parse(parseYaml(/^```yaml\n([\s\S]*?)\n```/.exec(evil)![1]!));
    expect(header).toMatchObject({ unit: 'EVIL-1', stage, mode: safeText(payload('mode'), 100) });
  });

  it('a synced unit whose repo is a payload is never replayed, so the payload reaches no brief (R69)', async () => {
    const w = makeWorld();
    ensureStore(w.base.vault);
    const { name, content } = createdFile(w, 'EVIL-2');
    commitRaw(w, `units/EVIL-2/events/${name}`, JSON.stringify({ ...JSON.parse(content), repo: payload('repo') }));
    const r = await dispatch(unitTool, { action: 'brief', id: 'EVIL-2', stage: 'define' }, w.as(ada, 1));
    expect(r.envelope.ok).toBe(false);
    expect(r.text).not.toMatch(/INJECTED|[\u202e\u0007]|M{501}/);
  });

  it('a custom mode with a long name still drives the brief', async () => {
    const w = makeWorld();
    const long = `careful-${'x'.repeat(120)}`;
    const ctx = w.as(ada);
    const config = { ...ctx.config, config: { ...ctx.config.config, modes: { [long]: { extends: 'sketch' } } } };
    await startUnit({ ...ctx, config }, 'CL-1', { mode: long });
    const { text } = await ok(unitTool, { action: 'brief', id: 'CL-1' }, { ...ctx, config });
    expect(text).toContain(`Run mode: **${long}**`);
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
