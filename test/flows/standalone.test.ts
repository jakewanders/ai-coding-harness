import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveMode } from '../../src/modes.js';
import { routeNext } from '../../src/conductor/route.js';
import { findTool } from '../../src/registry/index.js';
import { dispatch, type ToolContext } from '../../src/registry/tools.js';
import { isSafeId } from '../../src/store/local.js';
import { loadUnit } from '../../src/store/units.js';
import { deriveStatus } from '../../src/team/claims.js';
import { checkStart } from '../../src/team/check.js';
import { loadTeamView } from '../../src/team/view.js';
import { evidenceTool } from '../../src/tools/evidence.js';
import { execTool } from '../../src/tools/exec.js';
import { pullreqTool } from '../../src/tools/pullreq.js';
import { unitTool } from '../../src/tools/unit.js';
import { vcsTool } from '../../src/tools/vcs.js';
import { confirmationOf } from '../helpers/claims.js';
import { repoRoot } from '../helpers/ctx.js';
import { moveTo, stateOf } from '../helpers/units.js';
import { ada, bob, makeWorld, ok, startUnit } from '../helpers/world.js';

interface Call { tool: string; action: string; params: Record<string, unknown> }

/** Every call in the text's harness blocks, in order, with the placeholders filled in. */
function callsIn(text: string, values: Record<string, string> = {}): Call[] {
  let filled = text;
  for (const [from, to] of Object.entries(values)) filled = filled.split(from).join(to);
  return [...filled.matchAll(/```harness\n([\s\S]*?)```/g)].flatMap((block) =>
    block[1]!.trim().split('\n').map((line) => {
      const m = /^(\w+) (\w+) (\{.*\})$/.exec(line.trim())!;
      expect(m, line).toBeTruthy();
      return { tool: m[1]!, action: m[2]!, params: JSON.parse(m[3]!) as Record<string, unknown> };
    }));
}

const skill = (name: string): string => fs.readFileSync(path.join(repoRoot, 'skills', name, 'SKILL.md'), 'utf8');

/** Run the calls in the order written. None may ask or refuse; a synthesis without every column is a verdict. */
async function follow(calls: Call[], ctx: ToolContext, before: (c: Call) => Record<string, unknown> | void = () => {}): Promise<void> {
  expect(calls.length).toBeGreaterThan(0);
  for (const call of calls) {
    const params = { ...call.params, ...before(call) };
    const r = await dispatch(findTool(call.tool)!, { action: call.action, ...params }, ctx);
    const label = `${call.tool} ${call.action}: ${r.text}`;
    if (call.tool === 'evidence' && call.action === 'synthesize') expect(r.envelope.summary, label).toMatch(/^verdict /);
    else expect(r.envelope.ok, label).toBe(true);
  }
}

/** No claim is left, and this agent's next start asks nothing. */
async function expectFree(ctx: ToolContext, id: string): Promise<void> {
  expect(stateOf(ctx, id).claim).toBeNull();
  await startUnit(ctx, 'NEXT-1');
}

async function finished(ctx: ToolContext, id: string): Promise<void> {
  moveTo(ctx, id, 'wrap_up');
  await ok(unitTool, { action: 'report', id, stage: 'wrap_up', outcome: 'done', summary: 'shipped' }, ctx);
}

const brief = async (ctx: ToolContext, id: string, stage: string): Promise<string> =>
  (await ok(unitTool, { action: 'brief', id, stage }, ctx)).text;

beforeEach(() => {
  vi.stubEnv('GIT_CONFIG_COUNT', '1');
  vi.stubEnv('GIT_CONFIG_KEY_0', 'maintenance.auto');
  vi.stubEnv('GIT_CONFIG_VALUE_0', 'false');
});
afterEach(() => void vi.unstubAllEnvs());

describe('inspect (I2)', () => {
  const values = { '<pr url or #number>': '#7', 'pr-<number>': 'pr-7' };

  it('the skill, as written, reports and ends with no claim', async () => {
    const ctx = makeWorld().as(ada);
    await follow(callsIn(skill('inspect'), values), ctx);
    expect(stateOf(ctx, 'inspect-pr-7').reports!.inspect).toHaveLength(1);
    expect(loadUnit(ctx, 'pr-7')).toBeNull();
    await expectFree(ctx, 'inspect-pr-7');
  });

  it('the brief, as written, works for an inspection unit that exists and is finished', async () => {
    const ctx = makeWorld().as(ada);
    const id = 'inspect-pr-7';
    await ok(unitTool, { action: 'start', source: 'pr', ref: '#7', id }, ctx);
    await finished(ctx, id);
    await follow(callsIn(await brief(ctx, id, 'inspect')), ctx);
    expect(stateOf(ctx, id)).toMatchObject({ stage: 'wrap_up', reports: { inspect: [{ stage: 'inspect', outcome: 'done' }] } });
    await expectFree(ctx, id);
  });

  it('the brief with no unit starts an inspection unit', async () => {
    const ctx = makeWorld().as(ada);
    const calls = callsIn((await ok(unitTool, { action: 'brief', stage: 'inspect' }, ctx)).text, values);
    await follow(calls, ctx);
    expect(stateOf(ctx, 'inspect-pr-7').claim?.email).toBe(ada.email);
  });

  it.each([
    ['a ticket with a recorded PR', { source: 'ticket', ref: 'CL-1' }, 'CL-1', true],
    ['a ticket with no PR yet', { source: 'ticket', ref: 'CL-1' }, 'CL-1', false],
    ['a unit started from the PR', { source: 'pr', ref: '#7' }, 'pr-7', false],
  ] as const)('on %s at review the brief inspects a separate unit and leaves its verdict (R49)', async (_name, start, id, recorded) => {
    const w = makeWorld();
    const owner = w.as(ada);
    await ok(unitTool, { action: 'start', ...start }, owner);
    if (recorded) await ok(pullreqTool, { action: 'record', id, url: 'https://example.test/o/n/pull/7', base: 'main', head: id }, owner);
    moveTo(owner, id, 'review');
    await ok(unitTool, { action: 'report', id, stage: 'review', outcome: 'done', summary: 's', verdict: 'ship' }, owner);
    const before = stateOf(owner, id);
    expect(JSON.stringify(before.reviews)).toContain('ship');

    const inspector = w.as(bob, 1);
    const text = await brief(inspector, id, 'inspect');
    const calls = callsIn(text, values);
    expect(calls.map((c) => c.params.id)).toEqual(['inspect-pr-7', 'inspect-pr-7']);
    expect(text).not.toContain(`evidence synthesize { "id": "${id}"`);
    await follow(calls, inspector);
    await follow(callsIn(await brief(inspector, 'inspect-pr-7', 'inspect')), inspector);

    const after = stateOf(owner, id);
    for (const key of ['reviews', 'evidence', 'reports', 'claim', 'stage', 'cycle'] as const) expect(after[key], key).toEqual(before[key]);
    expect(stateOf(owner, 'inspect-pr-7').reports!.inspect).toHaveLength(1);
  });
});

describe('the inspection id takes the pull number from the path', () => {
  it.each([
    ['https://example.test/o/n/pull/7#issuecomment-987654', '7'],
    ['https://example.test/o/n/pull/7/files', '7'],
    ['https://example.test/o/n/pull/7?w=1&page=3', '7'],
    ['https://example.test/o/n/pull/7/commits/1234567', '7'],
    ['https://example.test/o/n/pull/7/', '7'],
    ['https://example.test/o/n/pulls/7', '7'],
    ['https://example.test/o/n/pull-requests/7/overview', '7'],
    ['https://example.test/o/p/_git/n/pullrequest/7?discussionId=55', '7'],
    ['https://example.test/o/n/-/merge_requests/7#note_987654', '7'],
    ['#7', '7'],
    ['7', '7'],
    ['PR #7', '7'],
    ['acme/app#7', '7'],
    ['!7', '7'],
    ['group/project!7', '7'],
    ['group/sub/project!7', '7'],
    ['MR !7', '7'],
    ['mr 7', '7'],
    ['PR !7', '7'],
    ['pull/7', '7'],
    ['merge_requests/7', '7'],
    ['group/sub/project#7', '7'],
    ['https://git.example.test/~ada/web/patches/12', '12'],
    ['https://review.example.test/c/web/+/123', '123'],
    ['https://gitlab.example.test/o/n/-/issues/3', '<number>'],
    ['https://example.test/o/n/issues/3?next=/pull/9', '<number>'],
    ['https://example.test/o/n/tree/v2#L120', '<number>'],
  ])('%s gives %s', async (ref, number) => {
    const ctx = makeWorld().as(ada);
    await ok(unitTool, { action: 'start', source: 'pr', ref, id: 'WORK-1' }, ctx);
    const calls = callsIn(await brief(ctx, 'WORK-1', 'inspect'));
    expect(calls.map((c) => c.params.id)).toEqual([`inspect-pr-${number}`, `inspect-pr-${number}`]);
  });

  it('a recorded PR url without a number is read the same way', async () => {
    const ctx = makeWorld().as(ada);
    await startUnit(ctx);
    await ok(pullreqTool, { action: 'record', id: 'CL-1', url: 'https://example.test/o/n/pull/7/files', base: 'main', head: 'CL-1' }, ctx);
    expect(callsIn(await brief(ctx, 'CL-1', 'inspect'))[0]!.params.id).toBe('inspect-pr-7');
  });
});

describe('screen (I2)', () => {
  it('the skill, as written, reports and ends with no claim', async () => {
    const ctx = makeWorld().as(ada);
    await follow(callsIn(skill('screen'), { '<id>': 'SC-1' }), ctx);
    await expectFree(ctx, 'SC-1');
  });

  it('the brief, as written, works for a unit that exists', async () => {
    const ctx = makeWorld().as(ada);
    await startUnit(ctx, 'SC-1');
    await ok(unitTool, { action: 'release', id: 'SC-1' }, ctx);
    await follow(callsIn(await brief(ctx, 'SC-1', 'screen')), ctx);
    expect(stateOf(ctx, 'SC-1').reports!.screen).toHaveLength(1);
    await expectFree(ctx, 'SC-1');
  });

  it('keeps the claim when the user goes straight into the conductor', async () => {
    expect(skill('screen')).toMatch(/keep the claim[^.]*conductor/i);
    const ctx = makeWorld().as(ada);
    await startUnit(ctx, 'SC-1');
    expect(await brief(ctx, 'SC-1', 'screen')).toMatch(/keep the claim[^.]*conductor/i);
    await follow(callsIn(skill('screen'), { '<id>': 'SC-1' }).filter((c) => c.action !== 'release' && c.action !== 'start'), ctx);
    expect(stateOf(ctx, 'SC-1').claim?.agent).toBe(ada.agent);
    expect(routeNext(stateOf(ctx, 'SC-1'), resolveMode('thorough', ctx.config.config))).toMatchObject({ next: 'define', decision: 'proceed' });
  });
});

describe('aftercare (I2, I3)', () => {
  const PR = 'https://example.test/o/n/pull/5';
  const values = { '<id>': 'CL-1', '<pr url>': PR, '<n>': '1' };
  const threads = [{ id: 'a1', author: 'u', body: 'It crashes since this landed', resolved: false }];

  async function shipped(): Promise<ToolContext> {
    const ctx = makeWorld().as(ada);
    await startUnit(ctx);
    await ok(pullreqTool, { action: 'record', id: 'CL-1', url: PR, base: 'main', head: 'CL-1' }, ctx);
    await ok(pullreqTool, { action: 'threads', id: 'CL-1', threads }, ctx);
    await finished(ctx, 'CL-1');
    return ctx;
  }

  it.each(['skill', 'brief'])('the %s, as written, ends with no claim and starts fix now without a prompt', async (from) => {
    const ctx = await shipped();
    const text = from === 'skill' ? skill('aftercare') : await brief(ctx, 'CL-1', 'aftercare');
    const calls = callsIn(text, values);
    expect(calls.at(-1)).toMatchObject({ action: 'start', params: { id: 'CL-1-fix-1' } });
    await follow(calls, ctx, (c) => (c.action === 'threads' ? { threads } : undefined));
    expect(stateOf(ctx, 'CL-1')).toMatchObject({ stage: 'wrap_up', claim: null, reports: { aftercare: [{ outcome: 'done' }] } });
    expect(stateOf(ctx, 'CL-1-fix-1').claim?.agent).toBe(ada.agent);
    expect(deriveStatus(stateOf(ctx, 'CL-1'), new Map(), ctx.now(), 120)).toBe('done');
  });

  it('the follow-up id it suggests for a unit with the longest id is one start accepts (R46)', async () => {
    const ctx = makeWorld().as(ada);
    const id = 'L'.repeat(100);
    await startUnit(ctx, id);
    await ok(pullreqTool, { action: 'record', id, url: PR, base: 'main', head: 'long' }, ctx);
    const fix = callsIn(await brief(ctx, id, 'aftercare'), { '<n>': '12' }).at(-1)!;
    expect(isSafeId(String(fix.params.id))).toBe(true);
  });
});

describe('respond (I2)', () => {
  const threads = [{ id: 't1', author: 'r', body: 'rename it', resolved: false }];

  async function atPr() {
    const w = makeWorld({ 'README.md': 'x\n' }, { under: process.env.HARNESS_HOME });
    const base = w.as(ada);
    const ctx = { ...base, config: { ...base.config, config: { ...base.config.config, repos: { [w.ns]: { commands: { check: 'true' } } } } } };
    await startUnit(ctx);
    await ok(vcsTool, { action: 'worktree', id: 'CL-1' }, ctx);
    for (const kind of ['self_critique', 'pii']) await ok(evidenceTool, { action: 'record', id: 'CL-1', kind, payload: { findings: [] } }, ctx);
    await ok(execTool, { action: 'run', id: 'CL-1', name: 'check' }, ctx);
    moveTo(ctx, 'CL-1', 'pr');
    await ok(pullreqTool, { action: 'record', id: 'CL-1', url: 'https://example.test/pr/5', base: 'main', head: 'CL-1' }, ctx);
    await ok(pullreqTool, { action: 'threads', id: 'CL-1', threads }, ctx);
    await ok(unitTool, { action: 'report', id: 'CL-1', stage: 'pr', outcome: 'done', summary: 'opened' }, ctx);
    const worktree = loadUnit(ctx, 'CL-1')!.state.worktree!;
    const before = (c: Call): Record<string, unknown> | void => {
      if (c.tool === 'vcs' && c.action === 'commit') fs.writeFileSync(path.join(worktree, 'fix.txt'), 'fixed\n');
      if (c.action === 'threads') return { threads };
    };
    return { ctx, before };
  }

  it.each(['skill', 'brief'])('standalone, the %s as written claims, reports and releases', async (from) => {
    const { ctx, before } = await atPr();
    await ok(unitTool, { action: 'release', id: 'CL-1' }, ctx);
    const text = from === 'skill' ? skill('respond') : await brief(ctx, 'CL-1', 'respond');
    await follow(callsIn(text, { '<id>': 'CL-1', '<n>': '1' }), ctx, before);
    expect(stateOf(ctx, 'CL-1').reports!.respond).toHaveLength(1);
    await expectFree(ctx, 'CL-1');
  }, 60_000);

  it.each(['skill', 'brief'])('dispatched by a conductor, the %s leaves the claim with the conductor', async (from) => {
    const { ctx, before } = await atPr();
    const text = from === 'skill' ? skill('respond') : await brief(ctx, 'CL-1', 'respond');
    expect(text).toMatch(/dispatched by a conductor[^.]*(skip|never)[^.]*release/i);
    const calls = callsIn(text, { '<id>': 'CL-1', '<n>': '1' }).filter((c) => c.action !== 'claim' && c.action !== 'release');
    await follow(calls, ctx, before);
    const state = stateOf(ctx, 'CL-1');
    expect(state).toMatchObject({ stage: 'pr', claim: { agent: ada.agent } });
    expect(routeNext(state, resolveMode('thorough', ctx.config.config))).toMatchObject({ next: 'wrap_up', decision: 'proceed' });
    await finished(ctx, 'CL-1'); // the conductor's wrap_up releases
    await expectFree(ctx, 'CL-1');
  }, 60_000);

  it('a brief with no open threads or no PR still says how to finish', async () => {
    const ctx = makeWorld().as(ada);
    await startUnit(ctx);
    for (const withPr of [false, true]) {
      if (withPr) await ok(pullreqTool, { action: 'record', id: 'CL-1', url: 'https://example.test/pr/5', base: 'main', head: 'CL-1' }, ctx);
      const text = await brief(ctx, 'CL-1', 'respond');
      expect(text).toContain('unit report');
      expect(text).toContain('unit release');
    }
    expect(await brief(ctx, 'CL-1', 'aftercare')).toContain('unit release');
  });
});

describe('a flow report is beside the core stages (I2)', () => {
  const report = (stage: string, more: Record<string, unknown> = {}) => ({ action: 'report', id: 'CL-1', stage, outcome: 'done', summary: 's', ...more });
  const mode = (ctx: ToolContext) => resolveMode('thorough', ctx.config.config);

  it.each(['inspect', 'screen', 'aftercare', 'respond'])('%s is accepted at any stage and changes no routing, stage, cycle or verdict', async (flow) => {
    const ctx = makeWorld().as(ada);
    await startUnit(ctx);
    moveTo(ctx, 'CL-1', 'review');
    await ok(unitTool, report('review', { verdict: 'ship' }), ctx);
    const before = stateOf(ctx, 'CL-1');
    await ok(unitTool, report(flow, { verdict: 'not_ready', outcome: 'failed' }), ctx);
    const after = stateOf(ctx, 'CL-1');
    for (const key of ['stage', 'cycle', 'reviews', 'claim'] as const) expect(after[key], key).toEqual(before[key]);
    expect(routeNext(after, mode(ctx))).toEqual(routeNext(before, mode(ctx)));
  });

  it.each(['conductor', 'batch', 'setup', 'build', 'toString'])('%s is still refused at define', async (stage) => {
    const ctx = makeWorld().as(ada);
    await startUnit(ctx);
    expect((await dispatch(unitTool, report(stage), ctx)).envelope.ok).toBe(false);
  });

  it('a flow done report at wrap_up neither finishes nor releases the unit', async () => {
    const ctx = makeWorld().as(ada);
    await startUnit(ctx);
    moveTo(ctx, 'CL-1', 'wrap_up');
    await ok(unitTool, report('aftercare'), ctx);
    const state = stateOf(ctx, 'CL-1');
    expect(state.claim?.agent).toBe(ada.agent);
    expect(deriveStatus(state, new Map(), ctx.now(), 120)).toBe('in_progress');
  });

  it('a blocked flow report waits on the owner, who can answer it, and leaves core routing alone', async () => {
    const w = makeWorld();
    const ctx = w.as(ada);
    await startUnit(ctx);
    await ok(unitTool, report('define'), ctx);
    const routed = routeNext(stateOf(ctx, 'CL-1'), mode(ctx));
    await ok(unitTool, report('inspect', { outcome: 'blocked', questions: ['Which branch?', 'Which locale?'] }), ctx);
    let state = stateOf(ctx, 'CL-1');
    expect(state.awaiting_answer).toBe(true);
    expect(routeNext(state, mode(ctx))).toEqual(routed);
    expect(deriveStatus(state, new Map(), ctx.now(), 120)).toBe('waiting_on_human');
    expect(checkStart('NEW-1', ada, loadTeamView(ctx), ctx.now(), 120).find((x) => x.code === 'waiting_on_you')?.message).toMatch(/^2 open questions/);

    moveTo(ctx, 'CL-1', 'build'); // moving the core stage does not answer the flow
    expect(stateOf(ctx, 'CL-1').awaiting_answer).toBe(true);
    const answer = { action: 'answer', id: 'CL-1', answers: { 'Which branch?': 'main', 'Which locale?': 'en-US' } };
    expect((await dispatch(unitTool, answer, w.as(bob, 1))).envelope.ok).toBe(false);
    await ok(unitTool, answer, w.as({ ...ada, agent: 'ada-session-2' }, 1));
    state = stateOf(ctx, 'CL-1');
    expect(state.awaiting_answer).toBe(false);
    expect(state.stage).toBe('build');
  });

  it('a flow report does not answer the core stage question', async () => {
    const ctx = makeWorld().as(ada);
    await startUnit(ctx);
    await ok(unitTool, report('define', { outcome: 'blocked', questions: ['Which API?'] }), ctx);
    await ok(unitTool, report('screen'), ctx);
    const state = stateOf(ctx, 'CL-1');
    expect(state.awaiting_answer).toBe(true);
    expect(routeNext(state, mode(ctx))).toMatchObject({ decision: 'blocked', questions: ['Which API?'] });
  });
});

describe('route after an answer (R44)', () => {
  it('blocked, answer, route, report done, next stage', async () => {
    const marker = path.join(process.env.HARNESS_HOME!, 'gate-ran');
    const w = makeWorld({ '.harness.yaml': `schema: 1\ncustom_gates:\n  - id: touch_marker\n    stage: define\n    command: touch "${marker}"\n` });
    const ctx = w.as(ada);
    await startUnit(ctx);
    const define = { action: 'report', id: 'CL-1', stage: 'define', summary: 's' };
    const route = () => dispatch(unitTool, { action: 'route', id: 'CL-1' }, ctx);
    const questions = ['Which API?', 'Is toString enough?', 'constructor'];
    await ok(unitTool, { ...define, outcome: 'blocked', questions }, ctx);
    expect((await route()).envelope).toMatchObject({ ok: false, data: { decision: 'blocked', questions } });

    await ok(unitTool, { action: 'answer', id: 'CL-1', answers: { 'Which API?': 'v2' } }, ctx);
    expect((await route()).envelope.data).toMatchObject({ decision: 'blocked', questions: questions.slice(1) });
    await ok(unitTool, { action: 'answer', id: 'CL-1', answers: { 'Is toString enough?': 'yes', constructor: 'keep' } }, ctx);
    expect(deriveStatus(stateOf(ctx, 'CL-1'), new Map(), ctx.now(), 120)).toBe('in_progress');

    const head = w.head();
    expect((await route()).envelope).toMatchObject({ ok: true, data: { decision: 'proceed', next: 'define', from: 'define', questions: [] } });
    expect(w.head()).toBe(head);
    expect(fs.existsSync(marker)).toBe(false);

    await ok(unitTool, { ...define, outcome: 'done' }, ctx);
    expect((await route()).envelope).toMatchObject({ ok: true, data: { decision: 'proceed', next: 'build' } });
    expect(stateOf(ctx, 'CL-1').stage).toBe('build');
    expect(fs.existsSync(marker)).toBe(true);
  });

  it('asking the same question again waits again', async () => {
    const ctx = makeWorld().as(ada);
    await startUnit(ctx);
    const ask = { action: 'report', id: 'CL-1', stage: 'define', outcome: 'blocked', summary: 's', questions: ['Which API?'] };
    await ok(unitTool, ask, ctx);
    await ok(unitTool, { action: 'answer', id: 'CL-1', answers: { 'Which API?': 'v2' } }, ctx);
    await ok(unitTool, ask, ctx);
    expect(stateOf(ctx, 'CL-1').awaiting_answer).toBe(true);
    expect((await dispatch(unitTool, { action: 'route', id: 'CL-1' }, ctx)).envelope.summary).toMatch(/blocked/);
  });
});

describe('define records dependencies (P4, R43)', () => {
  it('the brief says to, and its call stops for the conductor before recording unfinished work (R62)', async () => {
    const ctx = makeWorld().as(ada);
    await startUnit(ctx);
    const text = await brief(ctx, 'CL-1', 'define');
    expect(text).toMatch(/blocking links/i);
    expect(text).toMatch(/don't guess/i);
    expect(text).toMatch(/warnings.*define report's summary/i);
    expect(text).toMatch(/needs_confirmation[\s\S]*subagent-etiquette[\s\S]*return its warnings to the conductor/i);
    expect(text).not.toMatch(/ask the user/i);
    expect(skill('define')).toMatch(/needs_confirmation[\s\S]*subagent-etiquette[\s\S]*return its warnings to the conductor/i);
    const call = callsIn(text, { '<blocking unit id>': 'CL-0' }).find((c) => c.action === 'depend')!;
    const asked = confirmationOf(await dispatch(unitTool, { action: 'depend', ...call.params }, ctx));
    expect(stateOf(ctx, 'CL-1').depends ?? []).toEqual([]);
    const r = await ok(unitTool, { action: 'depend', ...call.params, acknowledge: asked.acknowledge }, ctx);
    expect(r.envelope.data).toMatchObject({ depends: ['CL-0'], warnings: [{ code: 'depends_unfinished' }] });
    await ok(unitTool, { action: 'report', id: 'CL-1', stage: 'define', outcome: 'done', summary: 'waits on CL-0' }, ctx);
    expect(routeNext(stateOf(ctx, 'CL-1'), resolveMode('thorough', ctx.config.config))).toMatchObject({ next: 'build', decision: 'proceed' });
  });
});

describe('a released flow unit counts as done (R64)', () => {
  const status = (ctx: ToolContext, id: string) => {
    const view = loadTeamView(ctx);
    return deriveStatus(view.units.get(id)!, view.units, ctx.now(), 120);
  };

  it('an inspection unit, after the skill as written', async () => {
    const ctx = makeWorld().as(ada);
    await follow(callsIn(skill('inspect'), { '<pr url or #number>': '#7', 'pr-<number>': 'pr-7' }), ctx);
    expect(status(ctx, 'inspect-pr-7')).toBe('done');
  });

  it('a screened unit, after the skill as written, and it can still be started for the work itself', async () => {
    const ctx = makeWorld().as(ada);
    await follow(callsIn(skill('screen'), { '<id>': 'SC-1' }), ctx);
    expect(status(ctx, 'SC-1')).toBe('done');
    const again = await ok(unitTool, { action: 'start', source: 'ticket', ref: 'SC-1' }, ctx);
    expect(again.envelope.data).toMatchObject({ id: 'SC-1', existing: true });
    expect(status(ctx, 'SC-1')).toBe('in_progress');
  });

  it('not while the claim is held, after a blocked report, or once core work began', async () => {
    const ctx = makeWorld().as(ada);
    const screened = async (id: string, outcome = 'done') => {
      await startUnit(ctx, id);
      await ok(unitTool, { action: 'report', id, stage: 'screen', outcome, summary: 'valid' }, ctx);
    };
    await screened('SC-1');
    expect(status(ctx, 'SC-1')).toBe('in_progress');
    await screened('SC-2', 'failed');
    await ok(unitTool, { action: 'release', id: 'SC-2' }, ctx);
    expect(status(ctx, 'SC-2')).toBe('ready');
    await screened('SC-3');
    await ok(unitTool, { action: 'report', id: 'SC-3', stage: 'define', outcome: 'done', summary: 'scoped' }, ctx);
    await ok(unitTool, { action: 'release', id: 'SC-3' }, ctx);
    expect(status(ctx, 'SC-3')).toBe('ready');
    await screened('SC-4');
    moveTo(ctx, 'SC-4', 'build');
    await ok(unitTool, { action: 'release', id: 'SC-4' }, ctx);
    expect(status(ctx, 'SC-4')).toBe('ready');
  });

  it('a unit that waits on a released flow unit is not blocked by it', async () => {
    const ctx = makeWorld().as(ada);
    await follow(callsIn(skill('inspect'), { '<pr url or #number>': '#7', 'pr-<number>': 'pr-7' }), ctx);
    await startUnit(ctx, 'CL-1');
    await ok(unitTool, { action: 'depend', id: 'CL-1', on: ['inspect-pr-7'] }, ctx);
    expect(status(ctx, 'CL-1')).toBe('in_progress');
  });
});
