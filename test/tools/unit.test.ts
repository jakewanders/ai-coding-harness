import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { HeaderSchema } from '../../src/contracts/header.js';
import { defineGate, registerGate, allGates } from '../../src/registry/gates.js';
import { dispatch } from '../../src/registry/tools.js';
import { STAGES } from '../../src/registry/stages.js';
import { namespaceFor } from '../../src/store/units.js';
import { readEvents, eventsDir } from '../../src/store/log.js';
import { specTool } from '../../src/tools/spec.js';
import { unitTool } from '../../src/tools/unit.js';
import { startAnother } from '../helpers/claims.js';
import { makeCtx } from '../helpers/ctx.js';
import { makeRepo, runGit } from '../helpers/git.js';
import { makeTmpDir } from '../helpers/tmp.js';
import { localDirSegment } from '../../src/store/paths.js';
import { evidence, moveTo, pr, run, seed, stateOf, unitDirFor } from '../helpers/units.js';

function ctxInRepo() {
  const cwd = makeRepo({ 'README.md': 'x' });
  return makeCtx({ cwd });
}

function headerOf(text: string): unknown {
  const m = /```yaml\n([\s\S]*?)\n```/.exec(text);
  expect(m, 'brief has a yaml header').not.toBeNull();
  return parseYaml(m![1]!);
}

describe('unit start', () => {
  it('creates an untracked unit from text with a synthetic id and pins the text', async () => {
    const ctx = ctxInRepo();
    const r = await dispatch(unitTool, { action: 'start', source: 'text', text: 'Fix the login redirect loop.' }, ctx);
    expect(r.envelope.ok).toBe(true);
    const data = r.envelope.data as { id: string; tracked: boolean; stage: string };
    expect(data.id).toMatch(/^local-[0-9a-f]{8}$/);
    expect(data.tracked).toBe(false);
    expect(data.stage).toBe('define');
    const dir = unitDirFor(ctx, data.id);
    expect(fs.readFileSync(path.join(dir, 'source.md'), 'utf8')).toBe('Fix the login redirect loop.');
    const state = stateOf(ctx, data.id);
    expect(state.source).toEqual({ kind: 'text', ref: null, pinned: true });
    expect(state.timers).toHaveLength(1);
    expect(state.timers[0]).toMatchObject({ stage: 'define', ended_at: null });
    expect(r.envelope.next).toEqual([{ tool: 'unit', action: 'brief', why: expect.stringContaining(data.id) }]);
    expect(fs.existsSync(path.join(dir, 'history.md'))).toBe(true);
  });

  it('creates a tracked unit when an id is given, and for ticket sources', async () => {
    const ctx = ctxInRepo();
    const a = await dispatch(unitTool, { action: 'start', source: 'text', id: 'ABC-1', text: 'thing' }, ctx);
    expect(a.envelope.data).toMatchObject({ id: 'ABC-1', tracked: true });
    const b = await startAnother(ctx, { source: 'ticket', ref: 'ABC-2' });
    expect(b.envelope.data).toMatchObject({ id: 'ABC-2', tracked: true });
    expect(stateOf(ctx, 'ABC-2').source).toEqual({ kind: 'ticket', ref: 'ABC-2', pinned: false });
  });

  it('treats a duplicate id as a claim, and refuses an unknown mode and a ticket without a ref', async () => {
    const ctx = ctxInRepo();
    await dispatch(unitTool, { action: 'start', source: 'text', id: 'ABC-1', text: 'thing' }, ctx);
    const dup = await dispatch(unitTool, { action: 'start', source: 'text', id: 'ABC-1', text: 'thing' }, ctx);
    expect(dup.envelope.ok).toBe(true);
    expect(dup.envelope.summary).toBe('unit ABC-1 already exists; already held by this agent');
    expect(dup.envelope.data).toMatchObject({ existing: true });
    const mode = await dispatch(unitTool, { action: 'start', source: 'text', text: 'x', mode: 'nope' }, ctx);
    expect(mode.envelope.ok).toBe(false);
    expect(mode.envelope.summary).toContain('nope');
    const noref = await dispatch(unitTool, { action: 'start', source: 'ticket' }, ctx);
    expect(noref.envelope.ok).toBe(false);
  });

  it('unit start leaves exactly one unit.created event', async () => {
    const ctx = ctxInRepo();
    const r = await dispatch(unitTool, { action: 'start', source: 'text', id: 'ONE-1', text: 'Pinned.' }, ctx);
    expect(r.envelope.ok).toBe(true);
    const { events } = readEvents(ctx.vault, eventsDir(ctx.vault, namespaceFor(ctx.cwd), 'ONE-1'));
    expect(events.filter((e) => e.type === 'unit.created')).toHaveLength(1);
    expect(events.map((e) => e.type).sort()).toEqual(['doc.written', 'history.note', 'unit.created']);
    expect(fs.existsSync(path.join(ctx.vault, namespaceFor(ctx.cwd), 'units', 'ONE-1', 'state.json'))).toBe(false);
    const dup = await dispatch(unitTool, { action: 'start', source: 'text', id: 'ONE-1', text: 'Pinned.' }, ctx);
    expect(dup.envelope.ok).toBe(true);
    expect(readEvents(ctx.vault, eventsDir(ctx.vault, namespaceFor(ctx.cwd), 'ONE-1')).events).toEqual(events);
  });

  it('pins a file source from disk', async () => {
    const ctx = ctxInRepo();
    const file = path.join(ctx.cwd, 'req.md');
    fs.writeFileSync(file, '# Requirement\n\nDo it.\n');
    const r = await dispatch(unitTool, { action: 'start', source: 'file', ref: file }, ctx);
    expect(r.envelope.ok).toBe(true);
    const { id } = r.envelope.data as { id: string };
    expect(fs.readFileSync(path.join(unitDirFor(ctx, id), 'source.md'), 'utf8')).toBe('# Requirement\n\nDo it.\n');
  });
});

describe('unit status and list', () => {
  it('renders the one-line status and lists units in the namespace', async () => {
    const ctx = ctxInRepo();
    const empty = await dispatch(unitTool, { action: 'list' }, ctx);
    expect(empty.envelope.ok).toBe(true);
    expect(empty.envelope.data).toEqual({ namespace: namespaceFor(ctx.cwd), units: [] });
    await dispatch(unitTool, { action: 'start', source: 'text', id: 'ABC-1', text: 'a', mode: 'sketch' }, ctx);
    await startAnother(ctx, { source: 'text', id: 'ABC-2', text: 'b' });
    const status = await dispatch(unitTool, { action: 'status', id: 'ABC-1' }, ctx);
    expect(status.text.split('\n')[0]).toBe('ABC-1 · define · cycle 0 · sketch · no branch · held by Harness Test');
    const list = await dispatch(unitTool, { action: 'list' }, ctx);
    const units = (list.envelope.data as { units: Array<{ id: string }> }).units;
    expect(units.map((u) => u.id).sort()).toEqual(['ABC-1', 'ABC-2']);
    const missing = await dispatch(unitTool, { action: 'status', id: 'ZZZ-9' }, ctx);
    expect(missing.envelope.ok).toBe(false);
  });

  it('status and list show the claim holder, telling apart two people with the same name, and unclaimed units', async () => {
    const ctx = ctxInRepo();
    const sam1 = { ...ctx, actor: { email: 'sam@one.example', name: 'Sam Ito', agent: 's1', machine: 'm1' } };
    const sam2 = { ...ctx, actor: { email: 'sito@two.example', name: 'Sam Ito', agent: 's2', machine: 'm2' } };
    const ann = { ...ctx, actor: { email: 'ann@example.test', name: 'Ann\u001b[2J Lee', agent: 'a1', machine: 'm3' } };
    for (const [c, id] of [[sam1, 'H-1'], [sam2, 'H-2'], [ann, 'H-3'], [ann, 'H-4']] as const) {
      const r = await dispatch(unitTool, { action: 'start', source: 'ticket', ref: id }, c);
      expect(r.envelope.ok, r.text).toBe(true);
    }
    expect((await dispatch(unitTool, { action: 'release', id: 'H-4' }, ann)).envelope.ok).toBe(true);
    const line = async (id: string) => (await dispatch(unitTool, { action: 'status', id }, ctx)).text.split('\n')[0];
    expect(await line('H-1')).toMatch(/ · held by Sam Ito \(sam\)$/);
    expect(await line('H-2')).toMatch(/ · held by Sam Ito \(sito\)$/);
    expect(await line('H-3')).toMatch(/ · held by Ann \[2J Lee$/);
    expect(await line('H-4')).toMatch(/ · unclaimed$/);
    const status = await dispatch(unitTool, { action: 'status', id: 'H-1' }, ctx);
    expect(status.envelope.data).toMatchObject({ id: 'H-1', holder: 'Sam Ito (sam)' });
    const list = await dispatch(unitTool, { action: 'list' }, ctx);
    expect(list.text.split('\n').slice(0, 4).map((l) => l.split(' · ').at(-1))).toEqual(['held by Sam Ito (sam)', 'held by Sam Ito (sito)', 'held by Ann [2J Lee', 'unclaimed']);
    expect((list.envelope.data as { units: Array<{ holder: string | null }> }).units.map((u) => u.holder)).toEqual(['Sam Ito (sam)', 'Sam Ito (sito)', 'Ann [2J Lee', null]);
  });
});

describe('unit brief', () => {
  it('opens with a valid header, role block, source block, stage material and the stop banner', async () => {
    const ctx = ctxInRepo();
    await dispatch(unitTool, { action: 'start', source: 'text', id: 'ABC-1', text: 'Pinned requirement text.' }, ctx);
    const r = await dispatch(unitTool, { action: 'brief', id: 'ABC-1' }, ctx);
    expect(r.envelope.ok).toBe(true);
    expect(r.text.startsWith('```yaml\ncontract: harness-brief/1\n')).toBe(true);
    const header = HeaderSchema.parse(headerOf(r.text));
    expect(header).toMatchObject({ unit: 'ABC-1', stage: 'define', mode: 'thorough', repo: namespaceFor(ctx.cwd), root: ctx.root });
    expect(header.roles.tracker).toBe('unwired');
    expect(r.text).toContain('unwired — skip steps that need it and say so');
    expect(r.text).toContain('Pinned requirement text.');
    expect(r.text).toContain('# define');
    expect(r.text).toContain('Stop after this stage and report to the user.');
  });

  it('omits the banner when quiet and reports no pinned source for ticket units', async () => {
    const ctx = ctxInRepo();
    await dispatch(unitTool, { action: 'start', source: 'ticket', ref: 'ABC-3' }, ctx);
    const r = await dispatch(unitTool, { action: 'brief', id: 'ABC-3', quiet: true }, ctx);
    expect(r.text).not.toContain('Stop after this stage and report to the user.');
    expect(r.text).toContain('no pinned source');
  });

  it('renders an explicit stage, surfaces config errors, and fails for an unknown unit or stage', async () => {
    const ctx = ctxInRepo();
    fs.writeFileSync(path.join(ctx.cwd, '.harness.yaml'), 'schema: 1\nrepos:\n  x:\n    bogus: 1\n');
    const ctx2 = makeCtx({ cwd: ctx.cwd });
    await dispatch(unitTool, { action: 'start', source: 'text', id: 'ABC-1', text: 'a' }, ctx2);
    const r = await dispatch(unitTool, { action: 'brief', id: 'ABC-1', stage: 'build' }, ctx2);
    expect(r.text).toContain('# build');
    const header = HeaderSchema.parse(headerOf(r.text));
    expect(header.stage).toBe('build');
    expect(header.config_errors).toHaveLength(1);
    expect(r.text).toContain('repos.x.bogus');
    expect((await dispatch(unitTool, { action: 'brief', id: 'NOPE-1' }, ctx2)).envelope.ok).toBe(false);
    expect((await dispatch(unitTool, { action: 'brief', id: 'ABC-1', stage: 'nowhere' }, ctx2)).envelope.ok).toBe(false);
  });

  it('renders standalone flows without a unit', async () => {
    const ctx = ctxInRepo();
    const r = await dispatch(unitTool, { action: 'brief', stage: 'setup' }, ctx);
    expect(r.envelope.ok).toBe(true);
    const header = HeaderSchema.parse(headerOf(r.text));
    expect(header.stage).toBe('setup');
    expect(r.text).toContain('# setup');
    const core = await dispatch(unitTool, { action: 'brief', stage: 'build' }, ctx);
    expect(core.envelope.ok).toBe(false);
  });
});

describe('unit advance', () => {
  it('moves define to build when no gates apply and records timers and history', async () => {
    const ctx = ctxInRepo();
    await dispatch(unitTool, { action: 'start', source: 'text', id: 'ABC-1', text: 'a' }, ctx);
    const r = await dispatch(unitTool, { action: 'advance', id: 'ABC-1' }, ctx);
    expect(r.envelope.ok).toBe(true);
    expect(r.envelope.data).toMatchObject({ from: 'define', to: 'build', cycle: 0 });
    const state = stateOf(ctx, 'ABC-1');
    expect(state.stage).toBe('build');
    expect(state.timers.map((t) => t.stage)).toEqual(['define', 'build']);
    expect(state.timers[0]!.ended_at).not.toBeNull();
    expect(state.timers[1]!.ended_at).toBeNull();
    expect(fs.readFileSync(path.join(unitDirFor(ctx, 'ABC-1'), 'history.md'), 'utf8')).toMatch(/define.*build/);
    expect(r.envelope.next[0]).toMatchObject({ tool: 'unit', action: 'brief' });
  });

  it('refuses when a blocking gate fails and reports the remedy', async () => {
    const ctx = ctxInRepo();
    await dispatch(unitTool, { action: 'start', source: 'text', id: 'GATED-1', text: 'a' }, ctx);
    if (!allGates().some((g) => g.id === 'test_block_plan')) {
      registerGate(defineGate({
        id: 'test_block_plan', stage: 'build', description: 'test gate scoped to GATED-1', severity: 'block',
        check: (g) => (g.state.id !== 'GATED-1' || g.state.answers.unblock === 'yes' ? { pass: true } : { pass: false, remedy: 'answer unblock=yes' }),
      }));
    }
    await dispatch(unitTool, { action: 'advance', id: 'GATED-1' }, ctx);
    const blocked = await dispatch(unitTool, { action: 'advance', id: 'GATED-1' }, ctx);
    expect(blocked.envelope.ok).toBe(false);
    expect(blocked.text).toContain('answer unblock=yes');
    expect((blocked.envelope.data as { blocking: Array<{ id: string }> }).blocking.map((g) => g.id)).toContain('test_block_plan');
    expect(stateOf(ctx, 'GATED-1').stage).toBe('build');
  });

  it('honours an explicit target, skips stages per mode, and increments the cycle when review starts again', async () => {
    const ctx = ctxInRepo();
    await dispatch(unitTool, { action: 'start', source: 'text', id: 'ABC-1', text: 'a', mode: 'sketch' }, ctx);
    expect((await dispatch(unitTool, { action: 'advance', id: 'ABC-1', to: 'build' }, ctx)).envelope.ok).toBe(true);
    satisfyBuildGates(ctx, 'ABC-1');
    const r = await dispatch(unitTool, { action: 'advance', id: 'ABC-1' }, ctx);
    expect(r.envelope.data).toMatchObject({ from: 'build', to: 'pr' });
    await startAnother(ctx, { source: 'text', id: 'ABC-2', text: 'b' });
    expect((await dispatch(unitTool, { action: 'advance', id: 'ABC-2', to: 'build' }, ctx)).envelope.ok).toBe(true);
    satisfyBuildGates(ctx, 'ABC-2');
    expect((await dispatch(unitTool, { action: 'advance', id: 'ABC-2', to: 'review' }, ctx)).envelope.ok).toBe(true);
    expect(stateOf(ctx, 'ABC-2').cycle).toBe(0);
    expect((await dispatch(unitTool, { action: 'advance', id: 'ABC-2', to: 'build' }, ctx)).envelope.ok).toBe(true);
    satisfyBuildGates(ctx, 'ABC-2');
    const again = await dispatch(unitTool, { action: 'advance', id: 'ABC-2', to: 'review' }, ctx);
    expect(again.envelope.data).toMatchObject({ from: 'build', to: 'review', cycle: 1 });
    const bad = await dispatch(unitTool, { action: 'advance', id: 'ABC-2', to: 'nowhere' }, ctx);
    expect(bad.envelope.ok).toBe(false);
  });

});

/** Give a unit the evidence and green run the real build gates require in its current cycle. */
describe('unit advance into wrap_up', () => {
  const at = '2026-09-04T00:00:00.000Z';
  const prGatesGreen = [
    { kind: 'criteria_validation' as const, cycle: 0, recorded_at: at, payload: { results: [{ criterion: 'AC-1', status: 'proven', proof: 'test' }] } },
    { kind: 'claims' as const, cycle: 0, recorded_at: at, payload: { claims: [] } },
  ];

  async function unitAtPr(id: string) {
    const ctx = ctxInRepo();
    await dispatch(unitTool, { action: 'start', source: 'text', id, text: 'a' }, ctx);
    // criteria_validated reads the store's requirement.md and fails closed without one.
    await dispatch(specTool, { action: 'record', id, title: 'Thing', body: 'Do the thing.' }, ctx);
    await dispatch(specTool, { action: 'criteria', id, set: ['It works'] }, ctx);
    moveTo(ctx, id, 'pr');
    seed(ctx, id, prGatesGreen.map(evidence));
    return { ctx };
  }

  it('refuses while no pull request is recorded, and names the remedy', async () => {
    const { ctx } = await unitAtPr('CL-1');
    const r = await dispatch(unitTool, { action: 'advance', id: 'CL-1' }, ctx);
    expect(r.envelope.ok).toBe(false);
    expect((r.envelope.data as { blocking: Array<{ id: string }> }).blocking.map((g) => g.id)).toEqual(['pr_recorded']);
    expect(r.text).toContain('pullreq record');
    expect(stateOf(ctx, 'CL-1').stage).toBe('pr');
  });

  it('advances once the pull request is recorded', async () => {
    const { ctx } = await unitAtPr('CL-2');
    seed(ctx, 'CL-2', [pr({ url: 'https://example.test/pr/1', number: 1, base: 'main', head: 'CL-2', opened_at: at, threads: [] })]);
    const r = await dispatch(unitTool, { action: 'advance', id: 'CL-2' }, ctx);
    expect(r.envelope.ok).toBe(true);
    expect(stateOf(ctx, 'CL-2').stage).toBe('wrap_up');
  });

  it('advances with a waiver for pr_recorded (the user declined to open the PR)', async () => {
    const { ctx } = await unitAtPr('CL-3');
    seed(ctx, 'CL-3', [evidence({ kind: 'waiver', cycle: 0, recorded_at: at, payload: { gate: 'pr_recorded', rationale: 'PR left as drafts/pr-body.md for the user' } })]);
    const r = await dispatch(unitTool, { action: 'advance', id: 'CL-3' }, ctx);
    expect(r.envelope.ok).toBe(true);
    expect(stateOf(ctx, 'CL-3').stage).toBe('wrap_up');
  });

  it('the conductor route also stops at the missing pull request', async () => {
    const { ctx } = await unitAtPr('CL-4');
    const s = stateOf(ctx, 'CL-4');
    await dispatch(unitTool, { action: 'report', id: 'CL-4', stage: 'pr', outcome: 'done', summary: 'x' }, ctx);
    const r = await dispatch(unitTool, { action: 'route', id: 'CL-4' }, ctx);
    expect(r.envelope.ok).toBe(false);
    expect(stateOf(ctx, 'CL-4').stage).toBe('pr');
    expect(s.pr).toBeNull();
  });
});

function satisfyBuildGates(ctx: ReturnType<typeof makeCtx>, id: string) {
  const { cycle } = stateOf(ctx, id);
  const at = '2026-09-04T00:00:00.000Z';
  seed(ctx, id, [
    evidence({ kind: 'self_critique', cycle, recorded_at: at, payload: { findings: [] } }),
    evidence({ kind: 'pii', cycle, recorded_at: at, payload: { findings: [] } }),
    run({ id: `r-${cycle}`, command: 'true', exit: 0, summary: '', log: 'runs/l.log', started_at: at, ended_at: at, cycle }),
  ]);
}

describe('STAGES coverage', () => {
  it('every registered stage has a brief renderer that names itself', async () => {
    const ctx = ctxInRepo();
    await dispatch(unitTool, { action: 'start', source: 'text', id: 'ABC-1', text: 'a' }, ctx);
    for (const s of STAGES) {
      const r = await dispatch(unitTool, { action: 'brief', id: 'ABC-1', stage: s.name, quiet: true }, ctx);
      expect(r.envelope.ok, s.name).toBe(true);
      expect(r.text, s.name).toContain(`# ${s.name}`);
    }
  });
});

/** A one-commit repo whose root folder has exactly `name`. */
function repoNamed(name: string): string {
  const dir = path.join(makeTmpDir('harness-named'), name);
  fs.mkdirSync(dir);
  runGit(['init', '-q', '-b', 'main'], dir);
  runGit(['commit', '-q', '--allow-empty', '-m', 'initial'], dir);
  return dir;
}

describe('local namespaces', () => {
  it('a folder named My Repo+2 stores docs fine', async () => {
    const ctx = makeCtx({ cwd: repoNamed('My Repo+2') });
    const ns = `local/${localDirSegment('My Repo+2')}`;
    expect(ns).toMatch(/^local\/my-repo-2-[0-9a-f]{6}$/);
    expect(namespaceFor(ctx.cwd)).toBe(ns);
    expect(namespaceFor(repoNamed('+++'))).toMatch(/^local\/repo-[0-9a-f]{6}$/);
    const r = await dispatch(unitTool, { action: 'start', source: 'text', text: 'Fix the export.' }, ctx);
    expect(r.envelope.ok, r.text).toBe(true);
    const id = (r.envelope.data as { id: string; repo: string }).id;
    expect((r.envelope.data as { repo: string }).repo).toBe(ns);
    const spec = await dispatch(specTool, { action: 'record', id, title: 'Export', body: 'Make it work.' }, ctx);
    expect(spec.envelope.ok, spec.text).toBe(true);
    const docs = stateOf(ctx, id).docs!;
    expect(docs['source.md']!.startsWith(`${ns}/units/${id}/docs/source.md/`)).toBe(true);
    expect(docs['requirement.md']!.startsWith(`${ns}/`)).toBe(true);
  });

  it('team mode namespaces a remoteless repo per person through the tools', async () => {
    fs.writeFileSync(process.env.HARNESS_CONFIG!, 'schema: 1\nteam:\n  remote: git@example.test:acme/harness-team.git\n');
    const cwd = repoNamed('Shared App');
    const alice = makeCtx({ cwd });
    const bob = makeCtx({ cwd, actor: { email: 'bob@example.test', name: 'Bob', agent: 'agent-b', machine: 'm2' } });
    expect(alice.config.config.team?.remote).toBe('git@example.test:acme/harness-team.git');
    const nsOf = (email: string) => `local/${createHash('sha256').update(email).digest('hex').slice(0, 8)}/${localDirSegment('Shared App')}`;

    const a = await dispatch(unitTool, { action: 'start', source: 'ticket', ref: 'TM-1' }, alice);
    expect(a.envelope.ok, a.text).toBe(true);
    expect((a.envelope.data as { repo: string }).repo).toBe(nsOf('harness@example.test'));
    expect(fs.existsSync(eventsDir(alice.vault, nsOf('harness@example.test'), 'TM-1'))).toBe(true);
    // Bob's unrelated checkout with the same folder name does not collide with Alice's unit.
    const b = await dispatch(unitTool, { action: 'start', source: 'ticket', ref: 'TM-1' }, bob);
    expect(b.envelope.ok, b.text).toBe(true);
    expect((b.envelope.data as { repo: string }).repo).toBe(nsOf('bob@example.test'));
    const list = await dispatch(unitTool, { action: 'list' }, alice);
    expect(list.envelope.data).toMatchObject({ namespace: nsOf('harness@example.test') });
    expect(stateOf(alice, 'TM-1').created_by?.email).toBe('harness@example.test');
    expect(stateOf(bob, 'TM-1').created_by?.email).toBe('bob@example.test');

    // A repo with a usable remote shares one namespace across people.
    const remoteCwd = makeRepo({ 'README.md': 'x' }, { remote: 'git@example.test:acme/app.git' });
    const r = await dispatch(unitTool, { action: 'start', source: 'ticket', ref: 'TM-2' }, makeCtx({ cwd: remoteCwd }));
    expect((r.envelope.data as { repo: string }).repo).toBe('example.test/acme/app');
  });
});
