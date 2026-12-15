import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseHostPayload, renderContext } from '../../src/hooks/adapter.js';
import { runSessionStart } from '../../src/hooks/session-start.js';
import { dispatch, type ToolContext } from '../../src/registry/tools.js';
import { localRoot } from '../../src/store/paths.js';
import { createState, type Report, type UnitState } from '../../src/store/state.js';
import type { TeamView } from '../../src/team/check.js';
import type { Actor } from '../../src/team/identity.js';
import { readSessionId } from '../../src/team/session.js';
import { teamSummary } from '../../src/team/summary.js';
import { fetchStampFile, pendingCount } from '../../src/team/sync.js';
import { unitTool } from '../../src/tools/unit.js';
import { makeCtx, repoRoot } from '../helpers/ctx.js';
import { makeRepo } from '../helpers/git.js';
import { makeTeam, teamGit, teammatePushes } from '../helpers/team.js';
import { makeTmpDir } from '../helpers/tmp.js';
import { seed } from '../helpers/units.js';

const NOW = new Date('2026-12-15T12:00:00.000Z');
const T0 = NOW.getTime();
const minsAgo = (m: number): string => new Date(T0 - m * 60_000).toISOString();
const ada: Actor = { email: 'ada@example.com', name: 'Ada Byron', agent: 'sess-ada-1', machine: 'm1' };
const sam: Actor = { email: 'sam@example.com', name: 'Sam Ito', agent: 'sess-sam-1', machine: 'm2' };
const UUID = '5f0c2a4e-1b7d-4e8a-9c3f-0d2b6a7e8f91';
const CONTROL = /[\p{Cc}\p{Cf}]/u;

function unit(id: string, over: Partial<UnitState> = {}): UnitState {
  return { ...createState({ id, repo: 'local/x', tracked: true, source: { kind: 'text', ref: null, pinned: false }, mode: 'thorough', base_branch: 'main' }), ...over };
}
function held(id: string, by: Pick<Actor, 'email' | 'name' | 'agent'>, idleMin: number, over: Partial<UnitState> = {}): UnitState {
  return unit(id, {
    claim: { id: `claim-${id}`, email: by.email, name: by.name, agent: by.agent, at: minsAgo(idleMin + 5), acknowledged: [], takeover_of: null },
    last_activity: [{ email: by.email, agent: by.agent, at: minsAgo(idleMin) }],
    ...over,
  });
}
const questions = (n: number): Report => ({ stage: 'define', cycle: 0, outcome: 'blocked', summary: 's', questions: Array.from({ length: n }, (_, i) => `secret question ${i}?`), artifacts: {}, at: minsAgo(2) });
function view(units: UnitState[]): TeamView {
  return { ns: 'local/x', units: new Map(units.map((u) => [u.id, u])), files: new Map() };
}
const base = { now: NOW, staleMinutes: 120, unsynced: 0, notJoined: false, syncProblem: null };

describe('hooks.json and the adapter', () => {
  it('binds SessionStart to the guard bootstrap', () => {
    const hooks = JSON.parse(fs.readFileSync(path.join(repoRoot, 'hooks', 'hooks.json'), 'utf8')) as { hooks: Record<string, Array<{ matcher?: string; hooks: Array<{ command: string }> }>> };
    const start = hooks.hooks.SessionStart!;
    expect(start).toHaveLength(1);
    expect(start[0]!.matcher).toBeUndefined(); // every source: startup, resume, clear and compact
    expect(start[0]!.hooks[0]!.command).toBe('node "${CLAUDE_PLUGIN_ROOT}/hooks/guard.mjs" session_start');
  });

  it('parses a SessionStart payload with its session id', () => {
    expect(parseHostPayload(JSON.stringify({ hook_event_name: 'SessionStart', session_id: UUID, source: 'clear', cwd: '/w' }))).toEqual({ event: 'session-start', sessionId: UUID, cwd: '/w' });
    expect(parseHostPayload(JSON.stringify({ cwd: '/w' }), 'session_start')).toEqual({ event: 'session-start', cwd: '/w' });
    expect(parseHostPayload(JSON.stringify({ hook_event_name: 'SessionStart', session_id: 42, cwd: '/w' }))).toEqual({ event: 'session-start', cwd: '/w' });
  });

  it('renders the summary as SessionStart additionalContext, and nothing when empty', () => {
    const d = renderContext('SessionStart', 'harness team: hi.');
    expect(d.exit).toBe(0);
    expect(JSON.parse(d.stdout)).toEqual({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'harness team: hi.' } });
    expect(renderContext('SessionStart', '')).toEqual({ exit: 0, stdout: '', stderr: '' });
  });
});

describe('teamSummary', () => {
  it('summary lists held claims, waiting questions, stale claims and unsynced count', () => {
    const v = view([
      held('SIT-42', ada, 3, { stage: 'review' }),
      held('SIT-44', ada, 3, { awaiting_answer: true, reports: { define: [questions(2)] } }),
      held('SIT-58', sam, 200),
      held('SIT-60', sam, 3),
      unit('SIT-61'),
    ]);
    const text = teamSummary({ ...base, view: v, actor: ada, unsynced: 3 });
    expect(text).toBe('harness team: you hold SIT-42 (review). 2 questions wait on you (SIT-44). SIT-58 has a stale claim by Sam Ito. 3 changes not synced yet.');
    expect(text).not.toContain('secret question');
  });

  it('counts one of each in the singular and lists several stale claims', () => {
    const v = view([
      held('A-1', ada, 3, { awaiting_answer: true, reports: { define: [questions(1)] } }),
      held('B-1', sam, 300),
      held('B-2', { ...sam, name: 'Lee' }, 400),
    ]);
    expect(teamSummary({ ...base, view: v, actor: ada, unsynced: 1 })).toBe(
      'harness team: 1 question waits on you (A-1). B-1 (Sam Ito) and B-2 (Lee) have stale claims. 1 change not synced yet.',
    );
  });

  it('counts your claims from any of your sessions, and your own stale claim as held', () => {
    const v = view([held('A-1', { ...ada, agent: 'old-session' }, 300, { stage: 'build' })]);
    expect(teamSummary({ ...base, view: v, actor: ada })).toBe('harness team: you hold A-1 (build).');
  });

  it('summary is empty with nothing to report', () => {
    expect(teamSummary({ ...base, view: view([]), actor: ada })).toBe('');
    expect(teamSummary({ ...base, view: view([unit('A-1'), held('A-2', sam, 3)]), actor: ada })).toBe('');
    expect(teamSummary({ ...base, view: null, actor: null })).toBe('');
  });

  it('leaves out done units', () => {
    const doneReport: Report = { stage: 'wrap_up', cycle: 0, outcome: 'done', summary: 's', questions: [], artifacts: {}, at: minsAgo(1) };
    const v = view([held('A-1', ada, 3, { stage: 'wrap_up', reports: { wrap_up: [doneReport] } }), held('A-2', sam, 500, { stage: 'wrap_up', reports: { wrap_up: [doneReport] } })]);
    expect(teamSummary({ ...base, view: v, actor: ada })).toBe('');
  });

  it('says when the team store is not joined, and when sync is stuck', () => {
    expect(teamSummary({ ...base, view: null, actor: null, notJoined: true })).toBe(
      'harness team: a team remote is configured, but this machine has not joined the team store yet, so nothing syncs.',
    );
    const stuck = teamSummary({ ...base, view: null, actor: null, syncProblem: 'refused incoming commit abc by \u001b[31mEve: a .gitignore' });
    expect(stuck).toBe('harness team: sync is stuck: refused incoming commit abc by [31mEve: a .gitignore');
    expect(stuck).not.toMatch(CONTROL);
  });

  it('stays bounded with many units and strips control characters from teammate text', () => {
    const evil = { ...sam, name: `Sam\u0007\u001b]0;pwned\u0007 ${'x'.repeat(500)}` };
    const units = [
      ...Array.from({ length: 60 }, (_, i) => held(`MINE-${i}`, ada, 3)),
      ...Array.from({ length: 60 }, (_, i) => held(`WAIT-${i}`, ada, 3, { awaiting_answer: true, reports: { define: [questions(1)] } })),
      ...Array.from({ length: 60 }, (_, i) => held(`OLD-${i}`, evil, 500)),
    ];
    const text = teamSummary({ ...base, view: view(units), actor: ada, unsynced: 99, syncProblem: 'y'.repeat(5000) });
    expect(text.length).toBeLessThanOrEqual(1500);
    expect(text).not.toMatch(CONTROL);
    expect(text).toContain('and 55 more');
    expect(text).toContain('60 questions wait on you');
    expect(text).toContain('99 changes not synced yet.');
  });
});

/** A hermetic env for one hook run: its own home (so its own sessions folder), the given vault, and a pid to key by. */
function hookEnv(vault: string, over: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, HARNESS_HOME: makeTmpDir('session-start-home'), HARNESS_VAULT: vault, CLAUDE_PID: '424242', ...over };
  delete env.HARNESS_SESSION_ID;
  delete env.HARNESS_LOCAL;
  return env;
}
const payload = (cwd: string, sessionId: string | undefined = UUID) => ({ event: 'session-start' as const, cwd, ...(sessionId ? { sessionId } : {}) });

describe('runSessionStart', () => {
  it('writes the session id keyed by the Claude Code pid and summarizes a real team store', async () => {
    const { machines } = makeTeam(2);
    const repo = makeRepo({ 'README.md': 'x\n' });
    const on = (vault: string, actor: Actor, min: number, more: Partial<ToolContext> = {}): ToolContext =>
      ({ ...makeCtx({ cwd: repo, env: { ...process.env, HARNESS_HOME: makeTmpDir('ss-home'), HARNESS_VAULT: vault }, vault }), actor, now: () => new Date(T0 - min * 60_000), syncMode: 'inline', ...more });
    // Sam claimed W-2 five hours ago on his machine. Ada holds W-1 and W-3, and W-1's questions are not pushed yet.
    expect((await dispatch(unitTool, { action: 'start', source: 'ticket', ref: 'W-2' }, on(machines[1]!, sam, 300))).envelope.ok).toBe(true);
    const a = on(machines[0]!, ada, 1);
    expect((await dispatch(unitTool, { action: 'start', source: 'ticket', ref: 'W-1' }, a)).envelope.ok).toBe(true);
    expect((await dispatch(unitTool, { action: 'start', source: 'ticket', ref: 'W-3' }, a)).envelope.ok).toBe(true);
    seed({ ...a, syncMode: 'off' }, 'W-1', [{ type: 'report.recorded', data: { report: questions(2) } }]);
    expect(pendingCount(machines[0]!)).toBe(1);
    fs.rmSync(fetchStampFile(machines[0]!), { force: true }); // the inline syncs above fetched just now

    const env = hookEnv(machines[0]!, { HARNESS_IDENTITY: ada.email });
    const r = await runSessionStart(payload(repo), { env, now: () => NOW });
    expect(readSessionId(env, 424242)).toBe(UUID);
    expect(r.summary).toBe('harness team: you hold W-3 (define). 2 questions wait on you (W-1). W-2 has a stale claim by Sam Ito. 1 change not synced yet.');
  });

  it('is silent with nothing to report, and never creates a store', async () => {
    const repo = makeRepo({ 'README.md': 'x\n' });
    const vault = path.join(makeTmpDir('ss-vault'), 'team');
    const env = hookEnv(vault, { HARNESS_IDENTITY: ada.email });
    const r = await runSessionStart(payload(repo), { env, now: () => NOW });
    expect(r.summary).toBe('');
    expect(fs.existsSync(vault)).toBe(false);
    expect(readSessionId(env, 424242)).toBe(UUID);
  });

  it('fails soft outside a git repo, with no identity, with a broken config, and offline, and still writes the session id', async () => {
    const { machines } = makeTeam(1);
    const vault = machines[0]!;
    teamGit(vault, 'remote', 'set-url', 'origin', path.join(makeTmpDir('gone'), 'nowhere.git'));
    const outside = makeTmpDir('ss-outside');
    const config = path.join(makeTmpDir('ss-config'), 'config.yaml');
    fs.writeFileSync(config, 'schema: 1\nteam: [not, a, map\n');
    const cases: Array<[string, string, NodeJS.ProcessEnv]> = [
      ['outside a repo', outside, {}],
      ['no identity', makeRepo({ 'README.md': 'x\n' }), { HARNESS_IDENTITY: '', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }],
      ['broken config', makeRepo({ 'README.md': 'x\n' }), { HARNESS_CONFIG: config }],
    ];
    for (const [label, cwd, over] of cases) {
      const env = hookEnv(vault, over);
      if (label === 'no identity') {
        // a repo with no user.email of its own
        spawnSync('git', ['config', '--unset', 'user.email'], { cwd });
      }
      const r = await runSessionStart(payload(cwd), { env, now: () => NOW });
      expect(typeof r.summary, label).toBe('string');
      expect(r.summary, label).not.toMatch(/\bat .*\.(js|ts):\d+/); // no stack trace
      expect(readSessionId(env, 424242), label).toBe(UUID);
    }
  });

  it('says so when a team remote is configured but the store is not joined', async () => {
    const config = path.join(makeTmpDir('ss-config'), 'config.yaml');
    fs.writeFileSync(config, 'schema: 1\nteam:\n  remote: git@example.test:acme/harness-team.git\n');
    const repo = makeRepo({ 'README.md': 'x\n' });
    const env = hookEnv(path.join(makeTmpDir('ss-vault'), 'team'), { HARNESS_CONFIG: config, HARNESS_IDENTITY: ada.email });
    const r = await runSessionStart(payload(repo), { env, now: () => NOW });
    expect(r.summary).toBe('harness team: a team remote is configured, but this machine has not joined the team store yet, so nothing syncs.');
  });

  it('reports a refused incoming range (R73) so a stuck store is noticed', async () => {
    const { remote, machines } = makeTeam(1);
    teammatePushes(remote, { '.gitignore': '*\n' }, { author: 'Eve\u001b[2J Mallory' });
    const repo = makeRepo({ 'README.md': 'x\n' });
    const env = hookEnv(machines[0]!, { HARNESS_IDENTITY: ada.email });
    const r = await runSessionStart(payload(repo), { env, now: () => NOW });
    expect(r.summary).toMatch(/^harness team: sync is stuck: refused incoming commit [0-9a-f]{12} by Eve\[2J Mallory/);
    expect(r.summary).not.toMatch(CONTROL);
    // Still reported on the next session start, inside the fetch throttle window: read from the store, not the fetch.
    const again = await runSessionStart(payload(repo), { env, now: () => NOW });
    expect(again.summary).toBe(r.summary);
  });

  it('reports a rewritten upstream (R75)', async () => {
    const { remote, machines } = makeTeam(1);
    const vault = machines[0]!;
    const repo = makeRepo({ 'README.md': 'x\n' });
    const env = hookEnv(vault, { HARNESS_IDENTITY: ada.email });
    expect((await runSessionStart(payload(repo), { env, now: () => NOW })).summary).toBe('');
    // Someone replaces the remote's history with an unrelated one.
    const other = makeTmpDir('rewrite');
    teamGit(other, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(other, 'harness-team.yaml'), 'schema: 1\n');
    teamGit(other, 'add', '.');
    teamGit(other, '-c', 'user.name=X', '-c', 'user.email=x@example.test', 'commit', '-q', '-m', 'new');
    teamGit(other, 'push', '-q', '--force', remote, 'main:main');
    fs.rmSync(fetchStampFile(vault), { force: true });
    const r = await runSessionStart(payload(repo), { env, now: () => NOW });
    expect(r.summary).toMatch(/^harness team: sync is stuck: refused: the team repo's history was rewritten upstream/);
    expect(r.summary.length).toBeLessThanOrEqual(1500);
  });
});

describe('guard.mjs session_start end to end', () => {
  it('writes the session id and exits 0 with no output when there is nothing to report', () => {
    const env = hookEnv(path.join(makeTmpDir('ss-vault'), 'team'), { CLAUDE_PID: '515151', HARNESS_IDENTITY: ada.email });
    const r = spawnSync(process.execPath, [path.join(repoRoot, 'hooks', 'guard.mjs'), 'session_start'], {
      input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: UUID, source: 'startup', cwd: makeTmpDir('ss-cwd') }),
      encoding: 'utf8',
      env,
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe('');
    expect(JSON.parse(fs.readFileSync(path.join(localRoot(env), 'sessions', '515151.json'), 'utf8'))).toMatchObject({ session_id: UUID });
  });
});
