import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { dispatch, type ToolContext, type ToolResult } from '../../src/registry/tools.js';
import { eventsDir, readEvents, storeHead } from '../../src/store/log.js';
import { namespaceFor } from '../../src/store/units.js';
import type { Actor } from '../../src/team/identity.js';
import { fetchStampFile, pendingCount, pushLockFile, runSyncLoop } from '../../src/team/sync.js';
import { periodicTick, pollMs, startPeriodicSync } from '../../src/team/wiring.js';
import { unitTool } from '../../src/tools/unit.js';
import { confirmationOf } from '../helpers/claims.js';
import { makeCtx, repoRoot } from '../helpers/ctx.js';
import { makeRepo, runGit } from '../helpers/git.js';
import { makeTeam, teamGit } from '../helpers/team.js';
import { makeTmpDir } from '../helpers/tmp.js';
import { stateOf } from '../helpers/units.js';

const T0 = Date.parse('2026-12-15T10:00:00.000Z');
const ada: Actor = { email: 'ada@example.com', name: 'Ada', agent: 'ada-1', machine: 'm1' };
const bob: Actor = { email: 'bob@example.com', name: 'Bob', agent: 'bob-1', machine: 'm2' };
const TENTATIVE = "Claimed offline. Others can't see this claim until it syncs.";
const PENDING = 'Claim saved; it will sync shortly. Another sync on this machine is pushing it now.';
const DIST = path.join(repoRoot, 'dist');
const DIST_CLI = path.join(DIST, 'cli.js');

type Params = Record<string, unknown>;

/**
 * A team of two machines sharing one bare remote, both working in the same project checkout. Each machine has its
 * own clone (vault) and its own local root, and acts with sync inline unless told otherwise.
 */
function team() {
  const { remote, machines } = makeTeam(2);
  const repo = makeRepo({ 'README.md': 'x\n' });
  const ns = namespaceFor(repo);
  const machine = (vault: string) => {
    const env = { ...process.env, HARNESS_HOME: makeTmpDir('wiring-home'), HARNESS_VAULT: vault };
    const base = makeCtx({ cwd: repo, env, vault });
    return {
      vault,
      as: (actor: Actor, min = 0, more: Partial<ToolContext> = {}): ToolContext =>
        ({ ...base, actor, now: () => new Date(T0 + min * 60_000), syncMode: 'inline', ...more }),
      offline: () => teamGit(vault, 'remote', 'set-url', 'origin', path.join(makeTmpDir('gone'), 'nowhere.git')),
      online: () => teamGit(vault, 'remote', 'set-url', 'origin', remote),
    };
  };
  const [a, b] = machines.map(machine);
  const remoteHead = () => teamGit(remote, 'rev-parse', 'refs/heads/main');
  const events = (vault: string, id: string) => readEvents(vault, eventsDir(vault, ns, id)).events;
  return { remote, repo, ns, a: a!, b: b!, remoteHead, events };
}

async function call(ctx: ToolContext, params: Params): Promise<ToolResult> {
  return dispatch(unitTool, params, ctx);
}

async function ok(ctx: ToolContext, params: Params): Promise<ToolResult> {
  const r = await call(ctx, params);
  expect(r.envelope.ok, r.text).toBe(true);
  return r;
}

const start = (ctx: ToolContext, id = 'W-1') => ok(ctx, { action: 'start', source: 'ticket', ref: id });
const report = (ctx: ToolContext, id = 'W-1', summary = 'defined') =>
  call(ctx, { action: 'report', id, stage: 'define', outcome: 'blocked', summary, questions: [`q ${summary}`] });
const dataOf = (r: ToolResult) => r.envelope.data as Record<string, unknown>;

/**
 * Make `vault`'s next push lose a race: a pre-push hook first pushes `other`'s branch to the same remote, once.
 * That is a teammate whose push lands between our fetch and our push.
 */
function loseNextPushTo(vault: string, other: string): void {
  const hook = path.join(vault, '.git', 'hooks', 'pre-push');
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, [
    '#!/bin/sh',
    '[ -e .git/raced ] && exit 0',
    'touch .git/raced',
    `env -u GIT_DIR -u GIT_WORK_TREE -u GIT_INDEX_FILE -u GIT_QUARANTINE_PATH git -C '${other}' push -q origin refs/heads/main:refs/heads/main >/dev/null 2>&1`,
    'exit 0',
  ].join('\n'), { mode: 0o755 });
}

/** Wait until `test` holds, polling, for at most `ms`. */
async function until(test: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (test()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return test();
}

/** Run one unit call from dist in its own process, as the MCP server would (default sync mode: background). */
async function fromDist(cwd: string, vault: string, actor: Actor, params: Params): Promise<{ envelope: ToolResult['envelope']; ms: number }> {
  if (!fs.existsSync(DIST_CLI)) expect(spawnSync('npm', ['run', 'build'], { cwd: repoRoot }).status).toBe(0);
  const script = `
    const [dist, cwd, input] = process.argv.slice(1);
    const { makeContext } = await import(dist + '/server.js');
    const { dispatch } = await import(dist + '/registry/tools.js');
    const { unitTool } = await import(dist + '/tools/unit.js');
    const ctx = makeContext(cwd);
    const t = Date.now();
    const r = await dispatch(unitTool, JSON.parse(input), ctx);
    process.stdout.write(JSON.stringify({ envelope: r.envelope, ms: Date.now() - t }) + '\\n');
  `;
  const env = { ...process.env, HARNESS_VAULT: vault, HARNESS_HOME: makeTmpDir('wiring-dist-home'), HARNESS_IDENTITY: actor.email, HARNESS_SESSION_ID: actor.agent };
  const child = spawn(process.execPath, ['--input-type=module', '-e', script, DIST, cwd, JSON.stringify(params)], { stdio: ['ignore', 'pipe', 'inherit'], env });
  let out = '';
  child.stdout.on('data', (d: Buffer) => (out += d.toString()));
  const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
  expect(code).toBe(0);
  return JSON.parse(out) as { envelope: ToolResult['envelope']; ms: number };
}

/** Wait for any detached sync on `vault` to finish: its push lock gone and no pending commits, or the deadline. */
async function settled(vault: string, ms = 20_000): Promise<void> {
  await until(() => !fs.existsSync(pushLockFile(vault)), ms);
}

describe('ordinary writes push in the background', () => {
  it('background sync eventually pushes (inline in tests)', async () => {
    const t = team();
    await start(t.a.as(ada));
    expect(t.remoteHead()).toBe(storeHead(t.a.vault));
    expect((await report(t.a.as(ada, 1))).envelope.ok).toBe(true);
    expect(t.remoteHead()).toBe(storeHead(t.a.vault));
    expect(pendingCount(t.a.vault)).toBe(0);
  });

  it('writes succeed offline and are marked unsynced', async () => {
    const t = team();
    await start(t.a.as(ada));
    const pushed = t.remoteHead();
    t.a.offline();
    const r = await report(t.a.as(ada, 1));
    expect(r.envelope.ok, r.text).toBe(true); // a failed sync never fails the write
    expect(t.events(t.a.vault, 'W-1').some((e) => e.type === 'report.recorded')).toBe(true);
    expect(pendingCount(t.a.vault)).toBe(1);
    expect(t.remoteHead()).toBe(pushed);
  });

  it('an offline write is pushed by the next write once back online', async () => {
    const t = team();
    await start(t.a.as(ada));
    t.a.offline();
    await report(t.a.as(ada, 1), 'W-1', 'one');
    t.a.online();
    expect((await report(t.a.as(ada, 2), 'W-1', 'two')).envelope.ok).toBe(true);
    expect(pendingCount(t.a.vault)).toBe(0);
    expect(t.remoteHead()).toBe(storeHead(t.a.vault));
  });

  it('every kind of append syncs: release and ledger entries too', async () => {
    const t = team();
    await start(t.a.as(ada));
    await ok(t.a.as(ada, 1), { action: 'release', id: 'W-1' });
    expect(t.remoteHead()).toBe(storeHead(t.a.vault));
    const { ledgerTool } = await import('../../src/tools/ledger.js');
    const r = await dispatch(ledgerTool, { action: 'add', kind: 'ask', text: 'Keep one machine-wide write lock.' }, t.a.as(ada, 2));
    expect(r.envelope.ok, r.text).toBe(true);
    expect(t.remoteHead()).toBe(storeHead(t.a.vault));
  });

  it('sync off commits and pushes nothing', async () => {
    const t = team();
    await start(t.a.as(ada));
    const pushed = t.remoteHead();
    await report(t.a.as(ada, 1, { syncMode: 'off' }));
    expect(t.remoteHead()).toBe(pushed);
    expect(pendingCount(t.a.vault)).toBe(1);
  });
});

describe('sync plumbing', () => {
  it('a write that fails after its commit still asks for a push (M3)', async () => {
    const t = team();
    await start(t.a.as(ada));
    const ctx = t.a.as(ada, 1);
    const { record, loadUnit } = await import('../../src/store/units.js');
    const unit = loadUnit(ctx, 'W-1')!;
    const manifest = path.join(unit.dir, '.materialized.json');
    fs.rmSync(manifest, { force: true });
    fs.mkdirSync(manifest); // the bookkeeping after the commit fails
    fs.writeFileSync(path.join(unit.dir, 'plan.md'), '# Plan\n');
    expect(() => record(ctx, unit, [{ type: 'history.note', data: { text: 'with a doc' } }])).toThrow();
    expect(t.events(t.a.vault, 'W-1').some((e) => e.type === 'doc.written')).toBe(true);
    expect(t.remoteHead()).toBe(storeHead(t.a.vault));
  });

  it('an origin set through an included config file counts (M5)', async () => {
    const { hasOrigin } = await import('../../src/team/wiring.js');
    const t = team();
    const inc = path.join(makeTmpDir('inc'), 'remote.inc');
    const url = teamGit(t.a.vault, 'remote', 'get-url', 'origin');
    teamGit(t.a.vault, 'remote', 'remove', 'origin');
    expect(hasOrigin(t.a.vault)).toBe(false);
    fs.writeFileSync(inc, `[remote "origin"]\n\turl = ${url}\n`);
    teamGit(t.a.vault, 'config', 'include.path', inc);
    expect(hasOrigin(t.a.vault)).toBe(true);
    expect(hasOrigin(makeTmpDir('not-a-repo'))).toBe(false);
  });
});

describe('claims push in the foreground', () => {
  it('claim offline is tentative', async () => {
    const t = team();
    await start(t.a.as(ada));
    await ok(t.a.as(ada, 1), { action: 'release', id: 'W-1' });
    t.a.offline();
    const r = await ok(t.a.as(ada, 2), { action: 'claim', id: 'W-1' });
    expect(r.text).toContain(TENTATIVE);
    expect(dataOf(r)).toMatchObject({ tentative: true });
    expect(stateOf(t.a.as(ada), 'W-1').claim).toMatchObject({ email: ada.email, agent: ada.agent });
    expect(pendingCount(t.a.vault)).toBe(1);
  });

  it('start offline is tentative too', async () => {
    const t = team();
    t.a.offline();
    const r = await start(t.a.as(ada));
    expect(r.text).toContain(TENTATIVE);
    expect(dataOf(r)).toMatchObject({ tentative: true });
  });

  it('a claim that reaches the remote is confirmed', async () => {
    const t = team();
    const r = await start(t.a.as(ada));
    expect(r.text).not.toContain(TENTATIVE);
    expect(dataOf(r)).toMatchObject({ tentative: false });
    expect(t.remoteHead()).toBe(storeHead(t.a.vault));
  });

  it('a push another sync is still running is tentative, not confirmed (pushed:false, pending)', async () => {
    const t = team();
    await start(t.a.as(ada));
    await ok(t.a.as(ada, 1), { action: 'release', id: 'W-1' });
    const holder = spawn('sleep', ['30'], { stdio: 'ignore' });
    try {
      fs.writeFileSync(pushLockFile(t.a.vault), JSON.stringify({ pid: holder.pid, at: Date.now() }));
      const t0 = Date.now();
      const r = await ok(t.a.as(ada, 2, { syncLockWaitMs: 500 }), { action: 'claim', id: 'W-1' });
      expect(Date.now() - t0).toBeLessThan(5000);
      // final wave B11: queued behind another push on this machine is not offline
      expect(r.text).toContain(PENDING);
      expect(r.text).not.toContain('Claimed offline');
      expect(dataOf(r)).toMatchObject({ tentative: true, sync: 'pending' });
    } finally {
      holder.kill('SIGKILL');
      fs.rmSync(pushLockFile(t.a.vault), { force: true });
    }
  }, 60_000);

  it('losing a claim race returns needs_confirmation', async () => {
    const t = team();
    await start(t.a.as(ada));
    await ok(t.a.as(ada, 1), { action: 'release', id: 'W-1' });
    // Bob claims on his machine, and his push lands just after Ada's fetch.
    runSyncLoop(t.b.vault);
    await ok(t.b.as(bob, 2, { syncMode: 'off' }), { action: 'claim', id: 'W-1' });
    loseNextPushTo(t.a.vault, t.b.vault);
    const asked = confirmationOf(await call(t.a.as(ada, 3), { action: 'claim', id: 'W-1' }));
    expect(asked.warnings.map((w) => w.code)).toEqual(['claimed_by_other']);
    expect(asked.acknowledge).toMatch(/^[0-9a-f]{12}$/);
    expect(stateOf(t.a.as(ada), 'W-1').claim).toMatchObject({ email: bob.email, agent: bob.agent });
    // Ada's claim stays in history, and both machines agree on the remote.
    expect(t.events(t.a.vault, 'W-1').filter((e) => e.type === 'claim.taken').map((e) => e.actor.email)).toEqual([bob.email, ada.email]);
    expect(t.remoteHead()).toBe(storeHead(t.a.vault));
    // With the user's go-ahead the token takes it over.
    const taken = await ok(t.a.as(ada, 4), { action: 'claim', id: 'W-1', acknowledge: asked.acknowledge });
    expect(dataOf(taken)).toMatchObject({ tentative: false });
    expect(stateOf(t.a.as(ada), 'W-1').claim).toMatchObject({ email: ada.email });
  });

  it('losing a start race (a duplicate create) returns needs_confirmation', async () => {
    const t = team();
    await start(t.b.as(bob, 0, { syncMode: 'off' }), 'W-2');
    loseNextPushTo(t.a.vault, t.b.vault);
    const asked = confirmationOf(await call(t.a.as(ada, 1), { action: 'start', source: 'ticket', ref: 'W-2' }));
    expect(asked.warnings.map((w) => w.code)).toEqual(['claimed_by_other']);
    expect(stateOf(t.a.as(ada), 'W-2').claim).toMatchObject({ email: bob.email });
    expect(t.events(t.a.vault, 'W-2').filter((e) => e.type === 'unit.created')).toHaveLength(2);
  });

  it('the same person in another session counts as another agent in a race', async () => {
    const t = team();
    const adaTwo: Actor = { ...ada, agent: 'ada-2', machine: 'm2' };
    await start(t.a.as(ada));
    await ok(t.a.as(ada, 1), { action: 'release', id: 'W-1' });
    runSyncLoop(t.b.vault);
    await ok(t.b.as(adaTwo, 2, { syncMode: 'off' }), { action: 'claim', id: 'W-1' });
    loseNextPushTo(t.a.vault, t.b.vault);
    const asked = confirmationOf(await call(t.a.as(ada, 3), { action: 'claim', id: 'W-1' }));
    expect(asked.warnings.map((w) => w.code)).toEqual(['same_person_parallel']);
  });

  it('losing the race on advance with acknowledge returns needs_confirmation', async () => {
    const t = team();
    await start(t.a.as(ada));
    // Ada's claim goes stale: both Bob and Carol may take it over once their user agrees.
    const carol: Actor = { email: 'carol@example.com', name: 'Carol', agent: 'carol-1', machine: 'm3' };
    const later = 4 * 60;
    for (const m of [t.a, t.b]) runSyncLoop(m.vault);
    const bobAsk = confirmationOf(await call(t.b.as(bob, later, { syncMode: 'off' }), { action: 'claim', id: 'W-1' }));
    await ok(t.b.as(bob, later, { syncMode: 'off' }), { action: 'claim', id: 'W-1', acknowledge: bobAsk.acknowledge });
    loseNextPushTo(t.a.vault, t.b.vault);
    const carolAsk = confirmationOf(await call(t.a.as(carol, later), { action: 'advance', id: 'W-1' }));
    expect(carolAsk.warnings.map((w) => w.code)).toEqual(['stale_claim']);
    const r = await call(t.a.as(carol, later), { action: 'advance', id: 'W-1', acknowledge: carolAsk.acknowledge });
    const lost = confirmationOf(r);
    expect(lost.warnings.map((w) => w.code)).toEqual(['claimed_by_other']);
    // the race itself answers, right after the push: repeat advance with the new token (not a later write's refusal)
    expect(r.envelope.next[0]).toMatchObject({ tool: 'unit', action: 'advance' });
    expect(t.events(t.a.vault, 'W-1').filter((e) => e.type === 'stage.advanced')).toHaveLength(0);
    expect(stateOf(t.a.as(carol), 'W-1')).toMatchObject({ stage: 'define', claim: { email: bob.email } });
  });

  /** Ada claims W-1 offline (tentative), Bob claims it online (confirmed), and Ada comes back: nothing has synced. */
  async function lostWhileOffline() {
    const t = team();
    await start(t.a.as(ada));
    await ok(t.a.as(ada, 1), { action: 'release', id: 'W-1' });
    runSyncLoop(t.b.vault);
    t.a.offline();
    expect(dataOf(await ok(t.a.as(ada, 2), { action: 'claim', id: 'W-1' }))).toMatchObject({ tentative: true });
    expect(dataOf(await ok(t.b.as(bob, 3), { action: 'claim', id: 'W-1' }))).toMatchObject({ tentative: false });
    t.a.online();
    return t;
  }

  it('a tentative claim that loses on reconnect gets needs_confirmation on its next write (R80)', async () => {
    const t = await lostWhileOffline();
    const before = storeHead(t.a.vault);
    const refused = confirmationOf(await report(t.a.as(ada, 4), 'W-1', 'ADA-STRAY'));
    expect(refused.warnings.map((w) => w.code)).toEqual(['claimed_by_other']);
    expect(t.events(t.a.vault, 'W-1').some((e) => e.type === 'report.recorded')).toBe(false);
    expect(storeHead(t.a.vault)).not.toBe(before); // the forced fetch brought Bob's claim in, and nothing of Ada's was added on top
    expect(t.events(t.a.vault, 'W-1').at(-1)!.actor.email).toBe(ada.email); // still her losing claim.taken, rebased last
    // and a claim says the same at once: its forced fetch sees the remote first
    const again = confirmationOf(await call(t.a.as(ada, 5), { action: 'claim', id: 'W-1' }));
    expect(again.warnings.map((w) => w.code)).toEqual(['claimed_by_other']);
  });

  it('release by a tentative claim that lost says so instead of ok (R80)', async () => {
    const t = await lostWhileOffline();
    const r = await call(t.a.as(ada, 4), { action: 'release', id: 'W-1' });
    expect(r.envelope.ok, r.text).toBe(false);
    expect(r.text).toMatch(/held by Bob/);
    expect(t.events(t.a.vault, 'W-1').some((e) => e.type === 'claim.released' && e.actor.email === ada.email && e.at > new Date(T0 + 3 * 60_000).toISOString())).toBe(false);
    expect(stateOf(t.a.as(ada), 'W-1').claim).toMatchObject({ email: bob.email });
  });

  it('advance by a tentative claim that lost asks first, even inside the fetch throttle (R80)', async () => {
    const t = await lostWhileOffline();
    const asked = confirmationOf(await call(t.a.as(ada, 4), { action: 'advance', id: 'W-1' }));
    expect(asked.warnings.map((w) => w.code)).toEqual(['claimed_by_other']);
    expect(t.events(t.a.vault, 'W-1').filter((e) => e.type === 'stage.advanced')).toHaveLength(0);
  });

  it('a note from a tentative claim that lost is refused too: every write to the unit (R80)', async () => {
    const t = await lostWhileOffline();
    const { record, loadUnit } = await import('../../src/store/units.js');
    const ctx = t.a.as(ada, 4);
    const unit = loadUnit(ctx, 'W-1', { materialize: false })!;
    expect(() => record(ctx, unit, [{ type: 'history.note', data: { text: 'stray' } }])).toThrow(/needs a claim/);
    expect(t.events(t.a.vault, 'W-1').some((e) => e.type === 'history.note' && (e.data as { text: string }).text === 'stray')).toBe(false);
  });

  it.each([
    ['exec run', 'exec', { action: 'run', command: 'touch "$MARKER"' }],
    ['vcs branch', 'vcs', { action: 'branch' }],
    ['vcs worktree', 'vcs', { action: 'worktree' }],
    ['vcs commit', 'vcs', { action: 'commit', message: 'W-1: sneak' }],
    ['pullreq body', 'pullreq', { action: 'body' }],
  ] as const)('%s on a tentative claim that lost runs nothing and asks first (R80 preflight)', async (_label, toolName, params) => {
    const t = await lostWhileOffline();
    const tools = {
      exec: (await import('../../src/tools/exec.js')).execTool,
      vcs: (await import('../../src/tools/vcs.js')).vcsTool,
      pullreq: (await import('../../src/tools/pullreq.js')).pullreqTool,
    };
    const marker = path.join(makeTmpDir('ran'), 'marker');
    const input = Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v).replace('$MARKER', marker)]));
    const effects = () => ({
      ran: fs.existsSync(marker),
      refs: runGit(['for-each-ref'], t.repo),
      worktrees: runGit(['worktree', 'list'], t.repo),
      head: runGit(['rev-parse', 'HEAD'], t.repo),
      status: runGit(['status', '--porcelain'], t.repo),
    });
    const before = effects();
    const r = await dispatch(tools[toolName], { id: 'W-1', ...input }, t.a.as(ada, 4));
    const asked = confirmationOf(r);
    expect(asked.warnings.map((w) => w.code)).toEqual(['claimed_by_other']);
    expect(r.text).not.toMatch(/not recorded/);
    expect(effects()).toEqual(before);
  }, 60_000);

  it('while still offline, writes on a tentative claim go on as before (R80)', async () => {
    const t = team();
    await start(t.a.as(ada));
    await ok(t.a.as(ada, 1), { action: 'release', id: 'W-1' });
    t.a.offline();
    await ok(t.a.as(ada, 2), { action: 'claim', id: 'W-1' });
    const r = await report(t.a.as(ada, 3));
    expect(r.envelope.ok, r.text).toBe(true);
  });

  it('a confirmed claim fetches nothing before its writes (R80 costs nothing on the normal path)', async () => {
    const t = team();
    await start(t.a.as(ada));
    t.a.offline(); // a fetch would fail loudly in the stamp; none must run
    const stamp = fs.readFileSync(fetchStampFile(t.a.vault), 'utf8');
    await new Promise((r) => setTimeout(r, 5));
    expect((await report(t.a.as(ada, 1))).envelope.ok).toBe(true);
    expect(fs.readFileSync(fetchStampFile(t.a.vault), 'utf8')).toBe(stamp);
  });

  it('claim fetches first, so a claim made elsewhere is seen before deciding', async () => {
    const t = team();
    await start(t.a.as(ada));
    const asked = confirmationOf(await call(t.b.as(bob, 1), { action: 'claim', id: 'W-1' }));
    expect(asked.warnings.map((w) => w.code)).toEqual(['claimed_by_other']);
  });

  it('start fetches first, so a unit created elsewhere is claimed, not created again', async () => {
    const t = team();
    await start(t.a.as(ada));
    await ok(t.a.as(ada, 1), { action: 'release', id: 'W-1' });
    const r = await start(t.b.as(bob, 2));
    expect(dataOf(r)).toMatchObject({ existing: true, tentative: false });
    expect(t.events(t.b.vault, 'W-1').filter((e) => e.type === 'unit.created')).toHaveLength(1);
  });

  it('check fetches (throttled) before answering', async () => {
    const t = team();
    await start(t.a.as(ada));
    const r = await ok(t.b.as(bob, 1), { action: 'check', id: 'W-1' });
    expect(dataOf(r)).toMatchObject({ exists: true, warnings: [expect.objectContaining({ code: 'claimed_by_other' })] });
  });

  it('a configured team remote with no origin is not joined, never solo: the claim is tentative', async () => {
    const t = team();
    const base = t.a.as(ada);
    const config = { ...base.config, config: { ...base.config.config, team: { ...base.config.config.team, remote: 'git@example.com:acme/team.git' } } };
    teamGit(t.a.vault, 'remote', 'remove', 'origin');
    const r = await start({ ...base, config });
    expect(dataOf(r)).toMatchObject({ tentative: true });
    expect(r.text).toMatch(/not joined/);
    expect(r.text).not.toMatch(/solo/);
  });

  it('a solo store claims as before: no tentative note', async () => {
    const r = await start(makeCtx({ actor: ada, syncMode: 'inline' }));
    expect(r.text).not.toContain(TENTATIVE);
    expect(dataOf(r)).toMatchObject({ tentative: false });
  });
});

describe('the server and the background process', () => {
  it('a real detached sync from dist pushes an ordinary write', async () => {
    const t = team();
    await start(t.a.as(ada));
    const r = await fromDist(t.repo, t.a.vault, ada, { action: 'report', id: 'W-1', stage: 'define', outcome: 'blocked', summary: 's', questions: ['q'] });
    expect(r.envelope.ok).toBe(true);
    expect(await until(() => t.remoteHead() === storeHead(t.a.vault), 20_000)).toBe(true);
    await settled(t.a.vault);
  }, 60_000);

  it('ordinary writes return promptly when the remote hangs', async () => {
    const t = team();
    await start(t.a.as(ada));
    const dir = makeTmpDir('hang');
    const hang = path.join(dir, 'hang.sh');
    fs.writeFileSync(hang, `#!/bin/sh\necho start >> '${dir}/log'\nsleep 6\necho end >> '${dir}/log'\n`, { mode: 0o755 });
    teamGit(t.a.vault, 'config', 'remote.origin.uploadpack', hang);
    teamGit(t.a.vault, 'config', 'remote.origin.receivepack', hang);
    const r = await fromDist(t.repo, t.a.vault, ada, { action: 'report', id: 'W-1', stage: 'define', outcome: 'blocked', summary: 's', questions: ['q'] });
    expect(r.envelope.ok).toBe(true);
    expect(r.ms).toBeLessThan(3000);
    // the detached sync did reach the hanging remote, and is left to finish before the temp dirs go
    expect(await until(() => fs.existsSync(path.join(dir, 'log')), 10_000)).toBe(true);
    await until(() => fs.readFileSync(path.join(dir, 'log'), 'utf8').includes('end'), 15_000);
    await settled(t.a.vault);
    expect(pendingCount(t.a.vault)).toBe(1);
  }, 60_000);

  it('the periodic tick retries a push an offline failure left pending, out of process', async () => {
    const t = team();
    if (!fs.existsSync(DIST_CLI)) expect(spawnSync('npm', ['run', 'build'], { cwd: repoRoot }).status).toBe(0);
    await start(t.a.as(ada));
    // Fetch works, push fails: the loop clears the dirty flag and the commit stays pending (Task 14 m5).
    teamGit(t.a.vault, 'config', 'remote.origin.pushurl', path.join(makeTmpDir('gone'), 'nowhere.git'));
    await report(t.a.as(ada, 1));
    expect(pendingCount(t.a.vault)).toBe(1);
    teamGit(t.a.vault, 'config', '--unset', 'remote.origin.pushurl');
    // A fetch just ran on this machine, but a pending push is never held back by the fetch throttle (M2).
    expect(periodicTick(t.a.vault, DIST_CLI)).toBe('started');
    expect(await until(() => pendingCount(t.a.vault) === 0, 20_000)).toBe(true);
    expect(t.remoteHead()).toBe(storeHead(t.a.vault));
    await settled(t.a.vault);
  }, 60_000);

  it('the periodic tick waits out the fetch throttle only when nothing is pending', async () => {
    const t = team();
    await start(t.a.as(ada));
    expect(pendingCount(t.a.vault)).toBe(0);
    expect(periodicTick(t.a.vault, '/nonexistent/cli.js')).toBe('throttled');
  });

  it('the periodic tick does nothing for a solo store, and while a push runs', () => {
    const root = makeTmpDir('wiring-solo');
    const solo = makeCtx({ vault: root });
    expect(periodicTick(solo.vault, '/nonexistent/cli.js')).toBe('solo');
    const t = team();
    fs.rmSync(fetchStampFile(t.a.vault), { force: true });
    fs.writeFileSync(pushLockFile(t.a.vault), JSON.stringify({ pid: process.pid, at: Date.now() }));
    expect(periodicTick(t.a.vault, '/nonexistent/cli.js')).toBe('busy');
    fs.rmSync(pushLockFile(t.a.vault), { force: true });
  });

  it('the server timer never keeps the process alive, and polls every team.poll_seconds', () => {
    const ctx = makeCtx();
    expect(pollMs(ctx.config.config)).toBe(30_000);
    expect(pollMs({ ...ctx.config.config, team: { ...ctx.config.config.team, poll_seconds: 7 } })).toBe(7000);
    const timer = startPeriodicSync(ctx);
    try {
      expect(timer.hasRef()).toBe(false);
    } finally {
      clearInterval(timer);
    }
  });
});

describe('team sync on the command line', () => {
  it('runs the loop, reports skipped for a solo store and not joined for a configured team remote', async () => {
    const { runCli } = await import('../../src/cli.js');
    expect(runCli(['team', 'push'])).toMatchObject({ code: 2, out: expect.stringMatching(/^usage: harness team sync/) });
    const solo = makeTmpDir('cli-solo');
    const { ensureStore } = await import('../../src/store/log.js');
    ensureStore(solo);
    const env = { ...process.env, HARNESS_VAULT: solo };
    expect(runCli(['team', 'sync'], env)).toEqual({ code: 0, out: 'Sync skipped: no team remote.' });
    fs.writeFileSync(process.env.HARNESS_CONFIG!, 'team:\n  remote: git@example.com:acme/team.git\n');
    expect(runCli(['team', 'sync'], env)).toEqual({ code: 1, out: 'Sync skipped: this machine has not joined the team store yet.' });
    expect(runCli(['team', 'sync', '--quiet'], env)).toEqual({ code: 1, out: '' });
  });

  it('pushes pending commits of a team store', async () => {
    const { runCli } = await import('../../src/cli.js');
    const t = team();
    await start(t.a.as(ada));
    await report(t.a.as(ada, 1, { syncMode: 'off' }));
    expect(runCli(['team', 'sync'], { ...process.env, HARNESS_VAULT: t.a.vault })).toMatchObject({ code: 0, out: expect.stringMatching(/^Synced: pushed 1 commit/) });
    expect(t.remoteHead()).toBe(storeHead(t.a.vault));
  });
});
