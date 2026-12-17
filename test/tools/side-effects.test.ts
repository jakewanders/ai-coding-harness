import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { dispatch, type ToolContext, type ToolDef, type ToolResult } from '../../src/registry/tools.js';
import { claimUnit, loadUnit } from '../../src/store/units.js';
import type { Actor } from '../../src/team/identity.js';
import { digestTool } from '../../src/tools/digest.js';
import { execTool } from '../../src/tools/exec.js';
import { evidenceTool } from '../../src/tools/evidence.js';
import { pullreqTool } from '../../src/tools/pullreq.js';
import { specTool } from '../../src/tools/spec.js';
import { unitTool } from '../../src/tools/unit.js';
import { vcsTool } from '../../src/tools/vcs.js';
import { confirmationOf } from '../helpers/claims.js';
import { makeCtx, repoRoot } from '../helpers/ctx.js';
import { makeRepo, runGit } from '../helpers/git.js';
import { moveTo, stateOf, unitDirFor } from '../helpers/units.js';
import { T0, ada, bob, makeWorld, ok, startUnit, takeOver } from '../helpers/world.js';

// A claim lost in the middle of a call (R38, R45). The second actor is real: another process claiming through the
// built server modules while the gate command, the run or git's hook is running.

type World = ReturnType<typeof makeWorld>;

const home = (): string => process.env.HARNESS_HOME!;
const scriptPath = (): string => path.join(home(), 'second-actor.mjs');
const armFile = (): string => path.join(home(), 'second-actor-armed');
const secondActor = (): string => `node "${scriptPath()}"`;

/** Arm the second actor: the next time its command runs, Bob takes CL-1 over (and, with `release`, lets it go). */
function arm(w: World, release = false): void {
  const dist = path.join(repoRoot, 'dist');
  fs.writeFileSync(scriptPath(), `import fs from 'node:fs';
const armed = ${JSON.stringify(armFile())};
if (!fs.existsSync(armed)) process.exit(0);
fs.rmSync(armed);
for (const key of Object.keys(process.env)) if (key.startsWith('GIT_')) delete process.env[key];
process.env.HARNESS_IDENTITY = ${JSON.stringify(bob.email)};
process.env.HARNESS_SESSION_ID = ${JSON.stringify(bob.agent)};
const { makeContext } = await import(${JSON.stringify(path.join(dist, 'server.js'))});
const { dispatch } = await import(${JSON.stringify(path.join(dist, 'registry/tools.js'))});
const { unitTool } = await import(${JSON.stringify(path.join(dist, 'tools/unit.js'))});
const ctx = makeContext(${JSON.stringify(w.repo)});
const asked = await dispatch(unitTool, { action: 'claim', id: 'CL-1' }, ctx);
await dispatch(unitTool, { action: 'claim', id: 'CL-1', acknowledge: asked.envelope.data.acknowledge }, ctx);
if (${release}) await dispatch(unitTool, { action: 'release', id: 'CL-1' }, ctx);
`);
  fs.writeFileSync(armFile(), '');
}

function gitHook(w: World, name: string): void {
  const file = path.join(w.repo, '.git', 'hooks', name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `#!/bin/sh\n${secondActor()} >/dev/null 2>&1 || true\n`, { mode: 0o755 });
}

/** A refusal after a side effect: the confirmation contract, what happened, and no bare "repeat the call". */
function expectUnrecorded(r: ToolResult, happened: RegExp): Record<string, unknown> {
  confirmationOf(r);
  expect(r.text).toMatch(happened);
  expect(r.text).toContain('not recorded');
  expect(r.text).toContain('Ask the user before continuing:');
  expect(r.text).toContain('`unit claim`');
  expect(r.text).not.toContain('repeat the original call');
  expect(r.envelope.next).toEqual([{ tool: 'unit', action: 'claim', why: expect.stringMatching(/ask the user.*acknowledge/i) }]);
  expect(r.envelope.next[0]!.why).not.toContain('then repeat');
  return (r.envelope.data as { unrecorded: Record<string, unknown> }).unrecorded;
}

/** A context whose first look at the clock (the preflight's) is the moment Bob takes the claim. */
async function losesClaimAfterPreflight(w: World, min = 2): Promise<ToolContext> {
  const { acknowledge } = (await ok(unitTool, { action: 'check', id: 'CL-1' }, w.as(bob, min))).envelope.data as { acknowledge: string };
  let taken = false;
  return {
    ...w.as(ada, min),
    now: () => {
      if (!taken) {
        taken = true;
        claimUnit(w.as(bob, min), { id: 'CL-1', ns: w.ns }, { acknowledge });
      }
      return new Date(T0 + min * 60_000);
    },
  };
}

/** CL-1 at build in its worktree, with the build gates met and a change to commit. */
async function readyToCommit(gate = false) {
  const files: Record<string, string> = { 'README.md': 'x\n' };
  if (gate) files['.harness.yaml'] = `schema: 1\ncustom_gates:\n  - id: second_actor\n    stage: build\n    command: ${secondActor()}\n`;
  const w = makeWorld(files, { under: home() });
  const me = w.as(ada);
  await startUnit(me);
  moveTo(me, 'CL-1', 'build');
  await ok(vcsTool, { action: 'worktree', id: 'CL-1' }, me);
  await ok(execTool, { action: 'run', id: 'CL-1', command: 'true' }, me);
  for (const kind of ['self_critique', 'pii']) await ok(evidenceTool, { action: 'record', id: 'CL-1', kind, payload: { findings: [] } }, me);
  const worktree = stateOf(me, 'CL-1').worktree ?? loadUnit(me, 'CL-1')!.state.worktree!;
  fs.writeFileSync(path.join(worktree, 'work.txt'), 'work\n');
  return { w, worktree, before: runGit(['rev-parse', 'HEAD'], worktree) };
}

const commit = { action: 'commit', id: 'CL-1', message: 'CL-1: work' };

describe('vcs commit', () => {
  it('re-checks the claim after the gates, before git add', async () => {
    const { w, worktree, before } = await readyToCommit(true);
    arm(w);
    const r = await dispatch(vcsTool, commit, w.as(ada, 2));
    confirmationOf(r);
    expect(runGit(['rev-parse', 'HEAD'], worktree)).toBe(before);
    expect(runGit(['status', '--porcelain'], worktree)).toBe('?? work.txt');
    expect(stateOf(w.as(ada), 'CL-1').commits).toEqual([]);
  }, 60_000);

  it('a commit whose record is refused says so, and a retry records that commit', async () => {
    const { w, worktree, before } = await readyToCommit();
    gitHook(w, 'post-commit');
    arm(w);
    const r = await dispatch(vcsTool, commit, w.as(ada, 2));
    const sha = runGit(['rev-parse', 'HEAD'], worktree);
    expect(sha).not.toBe(before);
    expect(expectUnrecorded(r, new RegExp(`Committed ${sha.slice(0, 7)}`))).toMatchObject({ sha });
    expect(r.text).toMatch(/records that commit/);
    expect(stateOf(w.as(ada), 'CL-1')).toMatchObject({ stage: 'build', commits: [] });
    expect(runGit(['ls-files'], w.base.vault)).not.toContain('pending');

    await takeOver(w.as(ada, 3));
    const retry = await ok(vcsTool, commit, w.as(ada, 3));
    expect(retry.envelope.data).toMatchObject({ sha, stage: 'review' });
    expect(runGit(['rev-parse', 'HEAD'], worktree)).toBe(sha);
    const state = stateOf(w.as(ada), 'CL-1');
    expect(state.stage).toBe('review');
    expect(state.commits).toEqual([expect.objectContaining({ sha, message: 'CL-1: work', files: ['work.txt'] })]);
    expect(runGit(['ls-files'], w.base.vault)).not.toContain('pending');
    expect((await dispatch(vcsTool, commit, w.as(ada, 4))).envelope.summary).toMatch(/nothing to commit/);
    expect(fs.readdirSync(unitDirFor(w.as(ada), 'CL-1')).filter((f) => f.includes('pending'))).toEqual([]);
  }, 60_000);

  it('a retry never adopts another commit', async () => {
    const { w, worktree } = await readyToCommit();
    gitHook(w, 'post-commit');
    arm(w);
    confirmationOf(await dispatch(vcsTool, commit, w.as(ada, 2)));
    fs.writeFileSync(path.join(worktree, 'manual.txt'), 'by hand\n');
    runGit(['add', '-A'], worktree);
    runGit(['commit', '-q', '-m', 'by hand'], worktree);
    await takeOver(w.as(ada, 3));
    const r = await dispatch(vcsTool, commit, w.as(ada, 3));
    expect(r.envelope.summary).toMatch(/nothing to commit/);
    expect(stateOf(w.as(ada), 'CL-1')).toMatchObject({ stage: 'build', commits: [] });
  }, 60_000);

  it('a new commit on top of an unrecorded one records both', async () => {
    const { w, worktree } = await readyToCommit();
    gitHook(w, 'post-commit');
    arm(w);
    confirmationOf(await dispatch(vcsTool, commit, w.as(ada, 2)));
    const first = runGit(['rev-parse', 'HEAD'], worktree);
    await takeOver(w.as(ada, 3));
    fs.writeFileSync(path.join(worktree, 'more.txt'), 'more\n');
    await ok(vcsTool, { ...commit, message: 'CL-1: more' }, w.as(ada, 3));
    const shas = stateOf(w.as(ada), 'CL-1').commits.map((c) => c.sha);
    expect(shas).toEqual([first, runGit(['rev-parse', 'HEAD'], worktree)]);
  }, 60_000);

  it('a record that fails for another reason also says what happened', async () => {
    const { w, worktree, before } = await readyToCommit();
    const plan = path.join(unitDirFor(w.as(ada), 'CL-1'), 'plan.md');
    fs.writeFileSync(plan, '-----BEGIN RSA PRIVATE KEY-----\n');
    const r = await dispatch(vcsTool, commit, w.as(ada, 2));
    expect(r.envelope.ok).toBe(false);
    expect(r.envelope.summary).toContain('refused to write');
    expect(r.text).toContain('not recorded');
    const sha = runGit(['rev-parse', 'HEAD'], worktree);
    expect(sha).not.toBe(before);
    fs.rmSync(plan);
    expect((await ok(vcsTool, commit, w.as(ada, 3))).envelope.data).toMatchObject({ sha });
  }, 60_000);

  it('a message the store would refuse is refused before the commit, so no commit is left unrecordable', async () => {
    const { w, worktree, before } = await readyToCommit();
    const r = await dispatch(vcsTool, { ...commit, message: 'CL-1: work\n\n-----BEGIN RSA PRIVATE KEY-----' }, w.as(ada, 2));
    expect(r.envelope.ok).toBe(false);
    expect(r.envelope.summary).toContain('refused to write');
    expect(runGit(['rev-parse', 'HEAD'], worktree)).toBe(before);
    await ok(vcsTool, commit, w.as(ada, 3));
  }, 60_000);
});

describe('a commit can always be recorded (R48)', () => {
  const KEY = `api_key=${'abcd1234'.repeat(3)}`;
  const WITHHELD = /withheld/;

  function files(worktree: string, ...names: string[]): void {
    for (const name of names) {
      fs.mkdirSync(path.dirname(path.join(worktree, name)), { recursive: true });
      fs.writeFileSync(path.join(worktree, name), name);
    }
  }
  const triggers: Array<[string, (w: World, worktree: string) => void, Record<string, unknown>]> = [
    ['file names that trip the screen only side by side', (_w, worktree) => files(worktree, 'src/auth-token.ts', 'src/validate-request.ts'),
      { message: 'CL-1: work', files: ['src/auth-token.ts', 'work.txt'] }],
    ['a message a hook changed into one that trips', (w) => {
      const hook = path.join(w.repo, '.git', 'hooks', 'commit-msg');
      fs.mkdirSync(path.dirname(hook), { recursive: true });
      fs.writeFileSync(hook, `#!/bin/sh\ncase "$(cat "$1")" in *work*) printf '\\n%s\\n' '${KEY}' >> "$1";; esac\n`, { mode: 0o755 });
    }, { message: expect.stringMatching(WITHHELD), files: ['work.txt'] }],
  ];

  for (const [name, trigger, recorded] of triggers) {
    it(`${name}: the commit records, and so does a later one`, async () => {
      const { w, worktree } = await readyToCommit();
      trigger(w, worktree);
      await ok(vcsTool, commit, w.as(ada, 2));
      const first = runGit(['rev-parse', 'HEAD'], worktree);
      files(worktree, 'later.md');
      await ok(vcsTool, { ...commit, message: 'CL-1: later' }, w.as(ada, 3));
      const state = stateOf(w.as(ada), 'CL-1');
      expect(state.commits).toEqual([
        expect.objectContaining({ sha: first, ...recorded }),
        expect.objectContaining({ sha: runGit(['rev-parse', 'HEAD'], worktree), message: 'CL-1: later', files: ['later.md'] }),
      ]);
      expect(state.stage).toBe('review');
      expect(JSON.stringify(w.events('CL-1'))).not.toContain(KEY);
    }, 60_000);

    it.each(['a retry', 'a later unrelated commit'])(`${name}: left pending, %s records it`, async (by) => {
      const { w, worktree } = await readyToCommit();
      trigger(w, worktree);
      const plan = path.join(unitDirFor(w.as(ada), 'CL-1'), 'plan.md');
      fs.writeFileSync(plan, '-----BEGIN RSA PRIVATE KEY-----\n'); // what keeps the first record from landing
      expect((await dispatch(vcsTool, commit, w.as(ada, 2))).envelope.ok).toBe(false);
      fs.rmSync(plan);
      const first = runGit(['rev-parse', 'HEAD'], worktree);
      const later = by !== 'a retry';
      if (later) files(worktree, 'later.md');
      await ok(vcsTool, later ? { ...commit, message: 'CL-1: later' } : commit, w.as(ada, 3));
      const { commits } = stateOf(w.as(ada), 'CL-1');
      expect(commits[0]).toEqual(expect.objectContaining({ sha: first, ...recorded }));
      expect(commits).toHaveLength(later ? 2 : 1);
      expect(JSON.stringify(w.events('CL-1'))).not.toContain(KEY);
    }, 60_000);
  }

  it('a branch name that trips is left out, and the commit still records', async () => {
    const { w, worktree } = await readyToCommit();
    runGit(['checkout', '-q', '-b', `fix/${KEY}`], worktree);
    await ok(vcsTool, commit, w.as(ada, 2));
    const state = stateOf(w.as(ada), 'CL-1');
    expect(state.commits).toHaveLength(1);
    expect(state.branch).toBe('CL-1');
    expect(JSON.stringify(w.events('CL-1'))).not.toContain(KEY);
  }, 60_000);
});

describe('exec run', () => {
  it('a refused record still returns the output, exit and log, and says a repeat runs it again', async () => {
    const w = makeWorld();
    await startUnit(w.as(ada));
    arm(w);
    const r = await dispatch(execTool, { action: 'run', id: 'CL-1', command: `echo RUN-OUTPUT; ${secondActor()}` }, w.as(ada, 1));
    const data = expectUnrecorded(r, /RUN-OUTPUT/);
    expect(data).toMatchObject({ exit: 0, summary: expect.stringContaining('RUN-OUTPUT'), log: expect.any(String) });
    expect(r.text).toContain(data.log as string);
    expect(r.text).toMatch(/runs the command again/);
    expect(r.envelope.next[0]!.why).toMatch(/runs the command again/);
    expect(fs.readdirSync(path.join(unitDirFor(w.as(ada), 'CL-1'), 'runs'))).toHaveLength(1);
    expect(stateOf(w.as(ada), 'CL-1').runs).toEqual([]);
  }, 60_000);

  it('claim_required keeps its contract after a run', async () => {
    const w = makeWorld();
    await startUnit(w.as(ada));
    arm(w, true);
    const r = await dispatch(execTool, { action: 'run', id: 'CL-1', command: `echo RUN-OUTPUT; ${secondActor()}; exit 3` }, w.as(ada, 1));
    expect(r.envelope).toMatchObject({ ok: false, summary: 'claim_required', data: { id: 'CL-1', warnings: [], unrecorded: { exit: 3 } }, next: [{ tool: 'unit', action: 'claim' }] });
    expect(r.text).toContain('RUN-OUTPUT');
    expect(r.text).toMatch(/runs the command again/);
    expect(r.text).not.toContain('repeat the original call');
  }, 60_000);
});

describe('vcs worktree and branch', () => {
  it('a worktree whose record is refused is recorded by the retry', async () => {
    const w = makeWorld({ 'README.md': 'x\n' }, { under: home() });
    await startUnit(w.as(ada));
    gitHook(w, 'post-checkout');
    arm(w);
    const data = expectUnrecorded(await dispatch(vcsTool, { action: 'worktree', id: 'CL-1' }, w.as(ada, 2)), /worktree/i);
    const dir = `${w.repo}.worktrees/CL-1`;
    expect(data).toMatchObject({ worktree: dir, branch: 'CL-1' });
    expect(fs.existsSync(dir)).toBe(true);
    expect(loadUnit(w.as(ada), 'CL-1')!.state).toMatchObject({ branch: null, worktree: null });

    await takeOver(w.as(ada, 3));
    expect((await ok(vcsTool, { action: 'worktree', id: 'CL-1' }, w.as(ada, 3))).envelope.data).toMatchObject({ worktree: dir, created: false });
    expect(loadUnit(w.as(ada), 'CL-1')!.state).toMatchObject({ branch: 'CL-1', worktree: dir });
    const head = w.head();
    await ok(vcsTool, { action: 'worktree', id: 'CL-1' }, w.as(ada, 4));
    expect(w.head()).toBe(head);
  }, 60_000);

  it.each(['another branch', 'another repo', 'a plain directory of an enclosing repo', 'a symlink'])('never adopts %s at the worktree path', async (what) => {
    const w = makeWorld({ 'README.md': 'x\n' }, { under: home() });
    await startUnit(w.as(ada));
    const dir = `${w.repo}.worktrees/CL-1`;
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    if (what === 'another branch') runGit(['worktree', 'add', '-q', '-b', 'someone-else', dir], w.repo);
    if (what === 'another repo') {
      fs.mkdirSync(dir);
      runGit(['init', '-q', '-b', 'CL-1'], dir);
      runGit(['commit', '-q', '--allow-empty', '-m', 'theirs'], dir);
    }
    if (what === 'a plain directory of an enclosing repo') {
      runGit(['init', '-q', '-b', 'CL-1'], home());
      fs.mkdirSync(dir);
    }
    if (what === 'a symlink') {
      runGit(['worktree', 'add', '-q', '-b', 'CL-1', `${w.repo}-elsewhere`], w.repo);
      fs.symlinkSync(`${w.repo}-elsewhere`, dir);
    }
    const head = w.head();
    const r = await dispatch(vcsTool, { action: 'worktree', id: 'CL-1' }, w.as(ada, 1));
    expect(r.envelope.ok).toBe(false);
    expect(r.envelope.summary).toMatch(/not adopted/);
    expect(w.head()).toBe(head);
    expect(loadUnit(w.as(ada), 'CL-1')!.state).toMatchObject({ branch: null, worktree: null });
  }, 60_000);

  it.each([
    ['branch', undefined],
    ['worktree', 'branch'],
  ])('vcs %s says what it checked out when the record is refused (isolation %s)', async (action, isolation) => {
    const w = makeWorld({ 'README.md': 'x\n' }, { under: home() });
    const config = { ...w.base.config, config: { ...w.base.config.config, repos: { [w.ns]: { capabilities: isolation ? { isolation: 'branch' as const } : {} } } } };
    await startUnit(w.as(ada));
    gitHook(w, 'post-checkout');
    arm(w);
    expectUnrecorded(await dispatch(vcsTool, { action, id: 'CL-1' }, { ...w.as(ada, 2), config }), /branch CL-1/i);
    await takeOver(w.as(ada, 3));
    await ok(vcsTool, { action, id: 'CL-1' }, { ...w.as(ada, 3), config });
    expect(stateOf(w.as(ada), 'CL-1').branch).toBe('CL-1');
  }, 60_000);
});

describe('creating the branch again under the same name is recorded (R53)', () => {
  it.each([
    ['branch', undefined],
    ['worktree', undefined],
    ['worktree', 'branch'],
  ])('vcs %s (isolation %s) records it, also on a retry after a refusal, and a plain repeat records nothing', async (action, isolation) => {
    const w = makeWorld({ 'README.md': 'x\n' }, { under: home() });
    const config = { ...w.base.config, config: { ...w.base.config.config, repos: { [w.ns]: { capabilities: isolation ? { isolation: 'branch' as const } : {} } } } };
    const call = { action, id: 'CL-1' };
    const as = (min: number): ToolContext => ({ ...w.as(ada, min), config });
    const sets = () => w.events('CL-1').filter((e) => e.type === 'field.set').length;
    const forget = () => {
      if (action === 'worktree' && !isolation) runGit(['worktree', 'remove', '--force', loadUnit(as(1), 'CL-1')!.state.worktree!], w.repo);
      else runGit(['checkout', '-q', 'main'], w.repo);
      runGit(['branch', '-D', 'CL-1'], w.repo);
    };
    await startUnit(as(0));
    await ok(vcsTool, call, as(0));
    expect(sets()).toBe(1);

    forget(); // the recorded name stays, and nothing on this machine has it
    await ok(vcsTool, call, as(1));
    expect(sets()).toBe(2);
    const head = w.head();
    await ok(vcsTool, call, as(1));
    expect(w.head()).toBe(head);

    forget();
    gitHook(w, 'post-checkout');
    arm(w);
    expectUnrecorded(await dispatch(vcsTool, call, as(2)), /branch CL-1/i);
    expect(sets()).toBe(2);
    await takeOver(as(3));
    await ok(vcsTool, call, as(3)); // creates nothing now, and still has that creation to record
    expect(sets()).toBe(3);
    const recorded = w.head();
    await ok(vcsTool, call, as(3));
    expect(w.head()).toBe(recorded);
  }, 120_000);

  it('checking out a branch that was already here, in place, is adopting it', async () => {
    const w = makeWorld({ 'README.md': 'x\n' }, { under: home() });
    const config = { ...w.base.config, config: { ...w.base.config.config, repos: { [w.ns]: { capabilities: { isolation: 'branch' as const } } } } };
    const ctx = { ...w.as(ada), config };
    await startUnit(ctx);
    await ok(vcsTool, { action: 'worktree', id: 'CL-1' }, ctx);
    runGit(['checkout', '-q', 'main'], w.repo);
    const head = w.head();
    await ok(vcsTool, { action: 'worktree', id: 'CL-1' }, ctx);
    expect(w.head()).not.toBe(head);
  }, 60_000);
});

describe('writers that record only a note', () => {
  it('vcs cleanup is re-checked and says what it removed', async () => {
    const { w, worktree } = await readyToCommit();
    runGit(['add', '-A'], worktree);
    runGit(['commit', '-q', '-m', 'unmerged'], worktree); // an unmerged branch is kept, so only a note is recorded
    const ctx = await losesClaimAfterPreflight(w);
    expectUnrecorded(await dispatch(vcsTool, { action: 'cleanup', id: 'CL-1' }, ctx), /removed worktree/i);
    expect(stateOf(w.as(ada), 'CL-1').history!.join('\n')).not.toContain('cleanup');
  }, 60_000);

  it('vcs cleanup retried after a refusal clears the branch it deleted', async () => {
    const w = makeWorld(undefined, { under: home() });
    await startUnit(w.as(ada));
    await ok(vcsTool, { action: 'worktree', id: 'CL-1' }, w.as(ada));
    confirmationOf(await dispatch(vcsTool, { action: 'cleanup', id: 'CL-1' }, await losesClaimAfterPreflight(w)));
    expect(runGit(['branch', '--list', 'CL-1'], w.repo)).toBe('');
    expect(stateOf(w.as(ada), 'CL-1').branch).toBe('CL-1');
    await takeOver(w.as(ada, 3));
    const retry = await ok(vcsTool, { action: 'cleanup', id: 'CL-1' }, w.as(ada, 3));
    expect(retry.envelope.data).toMatchObject({ branch_deleted: true });
    expect(stateOf(w.as(ada), 'CL-1').branch).toBeNull();
  }, 60_000);

  it('vcs cleanup keeps a branch that only exists on another machine', async () => {
    const w = makeWorld();
    await startUnit(w.as(ada));
    w.inject('CL-1', 'field.set', { field: 'branch', value: 'CL-1-elsewhere' }, ada);
    await ok(vcsTool, { action: 'cleanup', id: 'CL-1' }, w.as(ada, 1));
    expect(stateOf(w.as(ada), 'CL-1').branch).toBe('CL-1-elsewhere');
  });

  it('vcs cleanup keeps a deleted branch that someone went on to commit to elsewhere', async () => {
    const w = makeWorld(undefined, { under: home() });
    await startUnit(w.as(ada));
    await ok(vcsTool, { action: 'worktree', id: 'CL-1' }, w.as(ada));
    confirmationOf(await dispatch(vcsTool, { action: 'cleanup', id: 'CL-1' }, await losesClaimAfterPreflight(w)));
    const at = new Date(T0 + 150_000).toISOString();
    w.inject('CL-1', 'commit.recorded', { commit: { sha: 'f'.repeat(40), message: 'theirs', at, cycle: 0 } }, bob);
    await takeOver(w.as(ada, 3));
    await ok(vcsTool, { action: 'cleanup', id: 'CL-1' }, w.as(ada, 3));
    expect(stateOf(w.as(ada), 'CL-1').branch).toBe('CL-1');
  }, 60_000);

  it.each([
    ['vcs worktree set the branch again on the other clone', { action: 'worktree' }, 'CL-1'],
    ['vcs branch created the branch again on the other clone', { action: 'branch' }, 'CL-1'],
    ['vcs worktree created the branch in place on the other clone', { action: 'worktree', isolation: 'branch' }, 'CL-1'],
    ['nobody touched the branch', null, null],
  ] as const)('a cleanup retry across two clones, where %s', async (_name, bobWorks, branch) => {
    const origin = makeRepo({ 'README.md': 'x\n' }, { under: home() });
    /** One machine: its own checkout, store clone and working directories. */
    const machine = (name: string) => {
      const dir = path.join(home(), name);
      fs.mkdirSync(dir);
      const repo = path.join(dir, 'web');
      runGit(['clone', '-q', origin, repo], dir);
      runGit(['remote', 'set-url', 'origin', 'https://example.test/acme/web.git'], repo); // one namespace; never contacted
      const vault = path.join(dir, 'store');
      const base = makeCtx({ cwd: repo, env: { ...process.env, HARNESS_VAULT: vault, HARNESS_LOCAL: path.join(dir, 'local') } });
      return { repo, vault, as: (actor: Actor, min: number): ToolContext => ({ ...base, actor, now: () => new Date(T0 + min * 60_000) }) };
    };
    type Machine = ReturnType<typeof machine>;
    const sync = (from: Machine, to: Machine) => runGit(['pull', '-q', '--ff-only', from.vault, 'main'], to.vault);
    const [a, b] = [machine('ada'), machine('bob')];

    await startUnit(a.as(ada, 0));
    await ok(vcsTool, { action: 'worktree', id: 'CL-1' }, a.as(ada, 0));
    runGit(['clone', '-q', a.vault, b.vault], home());
    await takeOver(b.as(bob, 1));
    let synced = false;
    // Only tools write to either store; what moves between them is a git pull.
    const cleaning: ToolContext = {
      ...a.as(ada, 2),
      now: () => {
        // the takeover arrives between cleanup's preflight and its record
        if (!synced) {
          synced = true;
          sync(b, a);
        }
        return new Date(T0 + 120_000);
      },
    };
    confirmationOf(await dispatch(vcsTool, { action: 'cleanup', id: 'CL-1' }, cleaning));
    expect(runGit(['branch', '--list', 'CL-1'], a.repo)).toBe('');

    if (bobWorks) {
      const ctx = b.as(bob, 3);
      const repos: Record<string, { capabilities: { isolation: 'branch' } }> = 'isolation' in bobWorks ? { 'example.test/acme/web': { capabilities: { isolation: 'branch' } } } : {};
      const config = { ...ctx.config, config: { ...ctx.config.config, repos } };
      await ok(vcsTool, { action: bobWorks.action, id: 'CL-1' }, { ...ctx, config });
    }
    sync(b, a);
    await takeOver(a.as(ada, 4));
    const retry = await ok(vcsTool, { action: 'cleanup', id: 'CL-1' }, a.as(ada, 4));
    expect(retry.envelope.data).toMatchObject({ branch_deleted: bobWorks === null });
    expect(stateOf(a.as(ada, 5), 'CL-1').branch).toBe(branch);
    if (bobWorks) expect(runGit(['branch', '--list', 'CL-1'], b.repo)).toContain('CL-1');
  }, 120_000);

  it('vcs cleanup with nothing to do is still re-checked', async () => {
    const w = makeWorld();
    await startUnit(w.as(ada));
    const r = await dispatch(vcsTool, { action: 'cleanup', id: 'CL-1' }, await losesClaimAfterPreflight(w));
    confirmationOf(r);
    expect(r.text).toContain('repeat the original call');
  });

  it('pullreq body is re-checked and says the draft was written', async () => {
    const w = makeWorld();
    await startUnit(w.as(ada));
    const r = await dispatch(pullreqTool, { action: 'body', id: 'CL-1' }, await losesClaimAfterPreflight(w));
    expectUnrecorded(r, /pr-body\.md/);
    expect(stateOf(w.as(ada), 'CL-1').history!.join('\n')).not.toContain('pr body drafted');
  });

  it.each([
    ['digest write', digestTool, { action: 'write', summary: 's', decisions: [] }],
    ['spec criteria', specTool, { action: 'criteria', set: ['works'] }],
    ['spec related', specTool, { action: 'related', items: [] }],
  ] as Array<[string, ToolDef, Record<string, unknown>]>)('%s with unchanged content is re-checked', async (_name, tool, params) => {
    const w = makeWorld();
    await startUnit(w.as(ada));
    await ok(tool, { id: 'CL-1', ...params }, w.as(ada, 1)); // so the same write again captures nothing
    const ctx = await losesClaimAfterPreflight(w);
    confirmationOf(await dispatch(tool, { id: 'CL-1', ...params }, ctx));
  });

  it('digest history stays claim-free', async () => {
    const w = makeWorld();
    await startUnit(w.as(ada));
    await ok(digestTool, { action: 'history', id: 'CL-1', line: 'seen' }, w.as(bob, 1));
  });
});
