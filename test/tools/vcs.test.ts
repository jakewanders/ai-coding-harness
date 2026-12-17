import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { dispatch } from '../../src/registry/tools.js';
import { unitTool } from '../../src/tools/unit.js';
import { vcsTool } from '../../src/tools/vcs.js';
import { homeRelative } from '../../src/store/paths.js';
import { makeCtx } from '../helpers/ctx.js';
import { evidence, run, seed, stateOf, unitDirFor } from '../helpers/units.js';
import { landOnRemote, makeRepo, runGit } from '../helpers/git.js';

async function unitInRepo(opts: { remote?: boolean; under?: string; config?: string } = {}, id = 'VCS-1') {
  const files: Record<string, string> = { 'README.md': 'hello\n' };
  if (opts.config) files['.harness.yaml'] = opts.config;
  const repo = makeRepo(files, { remote: opts.remote ?? true, under: opts.under });
  const ctx = makeCtx({ cwd: repo });
  await dispatch(unitTool, { action: 'start', source: 'ticket', ref: id }, ctx);
  return { repo, ctx };
}

describe('vcs fetch', () => {
  it('fetches origin and notes whether a remote exists', async () => {
    const withRemote = await unitInRepo();
    const a = await dispatch(vcsTool, { action: 'fetch', id: 'VCS-1' }, withRemote.ctx);
    expect(a.envelope.ok).toBe(true);
    expect(a.envelope.data).toMatchObject({ remote: true });
    const without = await unitInRepo({ remote: false });
    const b = await dispatch(vcsTool, { action: 'fetch', id: 'VCS-1' }, without.ctx);
    expect(b.envelope.ok).toBe(true);
    expect(b.envelope.data).toMatchObject({ remote: false });
    expect(b.text).toMatch(/no remote/i);
  });
});

describe('vcs diff', () => {
  it('diffs against origin/main after fetching, so a remote commit shows up', async () => {
    const { repo, ctx } = await unitInRepo();
    landOnRemote(repo, { 'remote.txt': 'landed elsewhere\n' });
    fs.writeFileSync(path.join(repo, 'local.txt'), 'local work\n');
    const r = await dispatch(vcsTool, { action: 'diff', id: 'VCS-1' }, ctx);
    expect(r.envelope.ok).toBe(true);
    expect(r.envelope.data).toMatchObject({ ref: 'origin/main', remote: true, truncated: false });
    expect(r.text).toContain('remote.txt');
    expect(r.text).toContain('local.txt');
    const stat = await dispatch(vcsTool, { action: 'diff', id: 'VCS-1', stat: true }, ctx);
    expect(stat.text).toMatch(/remote\.txt\s*\|/);
  });

  it('refuses a local base-branch comparison when a remote exists', async () => {
    const { ctx } = await unitInRepo();
    const r = await dispatch(vcsTool, { action: 'diff', id: 'VCS-1', ref: 'main' }, ctx);
    expect(r.envelope.ok).toBe(false);
    expect(r.envelope.summary).toContain('origin/main');
  });

  it('falls back to the local base branch only without a remote, and says so', async () => {
    const { repo, ctx } = await unitInRepo({ remote: false });
    fs.writeFileSync(path.join(repo, 'local.txt'), 'x\n');
    const r = await dispatch(vcsTool, { action: 'diff', id: 'VCS-1' }, ctx);
    expect(r.envelope.ok).toBe(true);
    expect(r.envelope.data).toMatchObject({ ref: 'main', remote: false });
    expect(r.text).toMatch(/no remote/i);
    const head = await dispatch(vcsTool, { action: 'diff', id: 'VCS-1', against: 'head' }, ctx);
    expect(head.envelope.data).toMatchObject({ ref: 'HEAD' });
    expect(head.text).toContain('local.txt');
  });
});

describe('vcs worktree and branch', () => {
  it('creates a worktree in the container beside the repo and records a home-relative path and branch', async () => {
    const { repo, ctx } = await unitInRepo({ under: process.env.HARNESS_HOME! });
    const r = await dispatch(vcsTool, { action: 'worktree', id: 'VCS-1', title: 'Add the thing' }, ctx);
    expect(r.envelope.ok).toBe(true);
    const wt = path.join(path.dirname(repo), `${path.basename(repo)}.worktrees`, 'VCS-1');
    expect(fs.statSync(wt).isDirectory()).toBe(true);
    expect(runGit(['rev-parse', '--abbrev-ref', 'HEAD'], wt)).toBe('VCS-1-add-the-thing');
    const raw = fs.readFileSync(path.join(unitDirFor(ctx, 'VCS-1'), 'local.json'), 'utf8');
    expect(raw).toContain('"worktree": "~/');
    const state = stateOf(ctx, 'VCS-1');
    expect(state.worktree).toBe(wt);
    expect(state.branch).toBe('VCS-1-add-the-thing');
    const again = await dispatch(vcsTool, { action: 'worktree', id: 'VCS-1' }, ctx);
    expect(again.envelope.ok).toBe(true);
    expect(again.envelope.data).toMatchObject({ created: false, worktree: wt });
  });

  it('vcs worktree path never appears in the store', async () => {
    const { repo, ctx } = await unitInRepo({ under: process.env.HARNESS_HOME! });
    const r = await dispatch(vcsTool, { action: 'worktree', id: 'VCS-1', title: 'Add the thing' }, ctx);
    expect(r.envelope.ok).toBe(true);
    const wt = path.join(path.dirname(repo), `${path.basename(repo)}.worktrees`, 'VCS-1');
    expect(stateOf(ctx, 'VCS-1').worktree).toBe(wt);
    await dispatch(vcsTool, { action: 'cleanup', id: 'VCS-1' }, ctx);
    const needles = [wt, fs.realpathSync(path.dirname(wt)), homeRelative(wt, process.env.HARNESS_HOME!), path.basename(path.dirname(wt))];
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name === '.git') continue;
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) walk(abs);
        else files.push(abs);
      }
    };
    walk(ctx.vault);
    expect(files.length).toBeGreaterThan(0);
    // Every file in the store, plus every committed diff and message in its history.
    const texts = [...files.map((f) => fs.readFileSync(f, 'utf8')), runGit(['log', '-p', '--all', '--format=%B'], ctx.vault)];
    for (const needle of needles) {
      for (const text of texts) expect(text.includes(needle), needle).toBe(false);
    }
  });

  it('refused record leaves local.json unchanged', async () => {
    const { repo, ctx } = await unitInRepo({ under: process.env.HARNESS_HOME! });
    const dir = unitDirFor(ctx, 'VCS-1');
    const localJson = path.join(dir, 'local.json');
    // An uncaptured doc with a credential makes the next record refuse.
    fs.writeFileSync(path.join(dir, 'plan.md'), '-----BEGIN RSA PRIVATE KEY-----\n');
    const refused = await dispatch(vcsTool, { action: 'worktree', id: 'VCS-1' }, ctx);
    expect(refused.envelope.ok).toBe(false);
    expect(fs.existsSync(localJson)).toBe(false);
    expect(stateOf(ctx, 'VCS-1').worktree).toBeNull();
    // Now a clean worktree, then a refused cleanup keeps it recorded.
    fs.rmSync(path.join(dir, 'plan.md'));
    runGit(['worktree', 'remove', '--force', path.join(path.dirname(repo), `${path.basename(repo)}.worktrees`, 'VCS-1')], repo);
    expect((await dispatch(vcsTool, { action: 'worktree', id: 'VCS-1' }, ctx)).envelope.ok).toBe(true);
    const before = fs.readFileSync(localJson, 'utf8');
    fs.writeFileSync(path.join(dir, 'plan.md'), '-----BEGIN RSA PRIVATE KEY-----\n');
    const cleanup = await dispatch(vcsTool, { action: 'cleanup', id: 'VCS-1' }, ctx);
    expect(cleanup.envelope.ok).toBe(false);
    expect(fs.readFileSync(localJson, 'utf8')).toBe(before);
  });

  it('creates the branch in place when isolation is branch', async () => {
    const { repo, ctx } = await unitInRepo({ remote: false });
    const ns = stateOf(ctx, 'VCS-1').repo;
    fs.writeFileSync(path.join(repo, '.harness.yaml'), `schema: 1\nrepos:\n  "${ns}":\n    capabilities:\n      isolation: branch\n`);
    const ctx2 = makeCtx({ cwd: repo });
    const r = await dispatch(vcsTool, { action: 'worktree', id: 'VCS-1' }, ctx2);
    expect(r.envelope.ok).toBe(true);
    expect(r.envelope.data).toMatchObject({ isolation: 'branch', worktree: null, branch: 'VCS-1' });
    expect(runGit(['rev-parse', '--abbrev-ref', 'HEAD'], repo)).toBe('VCS-1');
    expect(stateOf(ctx2, 'VCS-1').worktree).toBeNull();
  });

  /** A context whose repo config sets capabilities.worktree_dir. */
  function withWorktreeDir(repo: string, ctx: ReturnType<typeof makeCtx>, dir: string) {
    const ns = stateOf(ctx, 'VCS-1').repo;
    fs.writeFileSync(path.join(repo, '.harness.yaml'), `schema: 1\nrepos:\n  "${ns}":\n    capabilities:\n      worktree_dir: ${JSON.stringify(dir)}\n`);
    runGit(['add', '.harness.yaml'], repo);
    runGit(['commit', '-q', '-m', 'config'], repo);
    return makeCtx({ cwd: repo });
  }

  it('puts the worktree inside the repo with worktree_dir, and keeps git status clean', async () => {
    const { repo, ctx } = await unitInRepo({ remote: false });
    const ctx2 = withWorktreeDir(repo, ctx, '.worktrees');
    const r = await dispatch(vcsTool, { action: 'worktree', id: 'VCS-1' }, ctx2);
    expect(r.envelope.ok).toBe(true);
    const wt = path.join(repo, '.worktrees', 'VCS-1');
    expect(fs.realpathSync(stateOf(ctx2, 'VCS-1').worktree!)).toBe(fs.realpathSync(wt));
    expect(runGit(['status', '--porcelain'], repo)).toBe('');
    const exclude = fs.readFileSync(path.join(repo, '.git', 'info', 'exclude'), 'utf8');
    expect(exclude.split('\n').filter((l) => l === '/.worktrees/')).toHaveLength(1);
    // A second unit doesn't add the line again.
    await dispatch(unitTool, { action: 'start', source: 'ticket', ref: 'VCS-2' }, ctx2);
    expect((await dispatch(vcsTool, { action: 'worktree', id: 'VCS-2' }, ctx2)).envelope.ok).toBe(true);
    const again = fs.readFileSync(path.join(repo, '.git', 'info', 'exclude'), 'utf8');
    expect(again.split('\n').filter((l) => l === '/.worktrees/')).toHaveLength(1);
  });

  it('resolves worktree_dir against the main checkout when run from inside a worktree', async () => {
    const { repo, ctx } = await unitInRepo({ remote: false });
    const ctx2 = withWorktreeDir(repo, ctx, '.worktrees');
    await dispatch(vcsTool, { action: 'worktree', id: 'VCS-1' }, ctx2);
    const inner = makeCtx({ cwd: path.join(repo, '.worktrees', 'VCS-1') });
    await dispatch(unitTool, { action: 'start', source: 'ticket', ref: 'VCS-2' }, inner);
    expect((await dispatch(vcsTool, { action: 'worktree', id: 'VCS-2' }, inner)).envelope.ok).toBe(true);
    expect(fs.existsSync(path.join(repo, '.worktrees', 'VCS-2'))).toBe(true);
    expect(fs.existsSync(path.join(repo, '.worktrees', 'VCS-1', '.worktrees'))).toBe(false);
  });

  it('refuses a worktree_dir that is the repo root or inside .git', async () => {
    for (const dir of ['.', '.git/wt']) {
      const { repo, ctx } = await unitInRepo({ remote: false });
      const ctx2 = withWorktreeDir(repo, ctx, dir);
      const r = await dispatch(vcsTool, { action: 'worktree', id: 'VCS-1' }, ctx2);
      expect(r.envelope.ok, dir).toBe(false);
      expect(r.envelope.summary).toContain('worktree_dir');
    }
  });

  it('branch creates or checks out the unit branch', async () => {
    const { repo, ctx } = await unitInRepo({ remote: false });
    const r = await dispatch(vcsTool, { action: 'branch', id: 'VCS-1', title: 'Fix it' }, ctx);
    expect(r.envelope.data).toMatchObject({ branch: 'VCS-1-fix-it', created: true });
    runGit(['checkout', '-q', 'main'], repo);
    const again = await dispatch(vcsTool, { action: 'branch', id: 'VCS-1' }, ctx);
    expect(again.envelope.data).toMatchObject({ branch: 'VCS-1-fix-it', created: false });
    expect(runGit(['rev-parse', '--abbrev-ref', 'HEAD'], repo)).toBe('VCS-1-fix-it');
  });
});

describe('vcs status and commit', () => {
  it('refuses to commit while a blocking gate fails, then commits and moves to review', async () => {
    const { ctx } = await unitInRepo();
    await dispatch(vcsTool, { action: 'worktree', id: 'VCS-1' }, ctx);
    await dispatch(unitTool, { action: 'advance', id: 'VCS-1', to: 'build' }, ctx);
    const wt = stateOf(ctx, 'VCS-1').worktree!;
    fs.writeFileSync(path.join(wt, 'feature.txt'), 'new\n');
    fs.mkdirSync(path.join(wt, 'src'));
    fs.writeFileSync(path.join(wt, 'src', 'deep.ts'), 'export {};\n');
    // A name that would fail the outgoing screen must not stop the record of a commit git already made.
    fs.writeFileSync(path.join(wt, 'secret=AAAAAAAAAAAAAAAAAAAAAAAAAAAA.txt'), 'x\n');

    const status = await dispatch(vcsTool, { action: 'status', id: 'VCS-1' }, ctx);
    expect(status.envelope.ok).toBe(true);
    expect((status.envelope.data as { entries: string[] }).entries.some((e) => e.includes('feature.txt'))).toBe(true);

    const refused = await dispatch(vcsTool, { action: 'commit', id: 'VCS-1', message: 'VCS-1: add feature' }, ctx);
    expect(refused.envelope.ok).toBe(false);
    expect(refused.text).toContain('self_critique');
    expect(refused.text).toContain('pii');
    expect(runGit(['status', '--porcelain'], wt)).toContain('feature.txt');

    seed(ctx, 'VCS-1', [
      evidence({ kind: 'self_critique', cycle: 0, recorded_at: '2026-09-04T00:00:00.000Z', payload: { findings: [] } }),
      evidence({ kind: 'pii', cycle: 0, recorded_at: '2026-09-04T00:00:00.000Z', payload: { findings: [] } }),
      run({ id: 'r1', command: 'true', exit: 0, summary: '', log: 'runs/x.log', started_at: '2026-09-04T00:00:00.000Z', ended_at: '2026-09-04T00:00:01.000Z' }),
    ]);
    const ok = await dispatch(vcsTool, { action: 'commit', id: 'VCS-1', message: 'VCS-1: add feature' }, ctx);
    expect(ok.envelope.ok).toBe(true);
    const data = ok.envelope.data as { sha: string; stage: string };
    expect(data.sha).toMatch(/^[0-9a-f]{7,40}$/);
    expect(data.stage).toBe('review');
    const after = stateOf(ctx, 'VCS-1');
    expect(after.stage).toBe('review');
    expect(after.commits).toHaveLength(1);
    expect(after.commits[0]).toMatchObject({ message: 'VCS-1: add feature', cycle: 0 });
    expect(after.commits[0]!.files).toEqual(['feature.txt', 'src/deep.ts']);
    expect(runGit(['log', '-1', '--format=%s'], wt)).toBe('VCS-1: add feature');
    expect(runGit(['status', '--porcelain'], wt)).toBe('');

    const nothing = await dispatch(vcsTool, { action: 'commit', id: 'VCS-1', message: 'again' }, ctx);
    expect(nothing.envelope.ok).toBe(false);
    expect(nothing.envelope.summary).toMatch(/nothing to commit/i);

    const st = await dispatch(vcsTool, { action: 'status', id: 'VCS-1' }, ctx);
    expect(st.envelope.data).toMatchObject({ ahead: 1, behind: 0, clean: true });
  });

  it('refuses to commit on a protected branch', async () => {
    const { repo, ctx } = await unitInRepo({ remote: false });
    fs.writeFileSync(path.join(repo, 'x.txt'), 'x\n');
    const r = await dispatch(vcsTool, { action: 'commit', id: 'VCS-1', message: 'oops' }, ctx);
    expect(r.envelope.ok).toBe(false);
    expect(r.envelope.summary).toContain('protected');
  });
});

describe('vcs cleanup', () => {
  it('removes the worktree, deletes a merged branch, and clears state', async () => {
    const { repo, ctx } = await unitInRepo();
    await dispatch(vcsTool, { action: 'worktree', id: 'VCS-1' }, ctx);
    const wt = stateOf(ctx, 'VCS-1').worktree!;
    expect(fs.existsSync(wt)).toBe(true);
    const r = await dispatch(vcsTool, { action: 'cleanup', id: 'VCS-1' }, ctx);
    expect(r.envelope.ok).toBe(true);
    expect(fs.existsSync(wt)).toBe(false);
    expect(runGit(['worktree', 'list'], repo)).not.toContain(wt);
    expect(runGit(['branch', '--list', 'VCS-1'], repo)).toBe('');
    const state = stateOf(ctx, 'VCS-1');
    expect(state.worktree).toBeNull();
    expect(r.envelope.data).toMatchObject({ worktree_removed: true, branch_deleted: true });
  });

  it('keeps an unmerged branch and says so', async () => {
    const { ctx } = await unitInRepo({ remote: false });
    await dispatch(vcsTool, { action: 'worktree', id: 'VCS-1' }, ctx);
    const wt = stateOf(ctx, 'VCS-1').worktree!;
    fs.writeFileSync(path.join(wt, 'w.txt'), 'w\n');
    runGit(['add', '-A'], wt);
    runGit(['commit', '-q', '-m', 'work'], wt);
    const r = await dispatch(vcsTool, { action: 'cleanup', id: 'VCS-1' }, ctx);
    expect(r.envelope.ok).toBe(true);
    expect(r.envelope.data).toMatchObject({ worktree_removed: true, branch_deleted: false });
    expect(r.text).toMatch(/not merged/i);
  });
});
