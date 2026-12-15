import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCommand } from '../../src/exec/run.js';
import { dispatch } from '../../src/registry/tools.js';
import { expandHome } from '../../src/store/paths.js';
import { eventsDir, readEvents } from '../../src/store/log.js';
import { namespaceFor } from '../../src/store/units.js';
import { execTool } from '../../src/tools/exec.js';
import { unitTool } from '../../src/tools/unit.js';
import { makeCtx } from '../helpers/ctx.js';
import { run, seed, stateOf, unitDirFor } from '../helpers/units.js';
import { makeRepo, runGit } from '../helpers/git.js';

async function unitCtx(files: Record<string, string> = { 'README.md': 'x' }, id = 'ABC-1') {
  const ctx = makeCtx({ cwd: makeRepo(files) });
  await dispatch(unitTool, { action: 'start', source: 'ticket', ref: id }, ctx);
  return ctx;
}

describe('runCommand', () => {
  it('captures stdout, stderr and the exit code', async () => {
    const r = await runCommand('echo out; echo err 1>&2; exit 3', { cwd: process.env.HARNESS_HOME!, timeoutMs: 5000 });
    expect(r).toMatchObject({ exit: 3, timedOut: false });
    expect(r.stdout.trim()).toBe('out');
    expect(r.stderr.trim()).toBe('err');
  });

  it('kills a command that exceeds the timeout', async () => {
    const r = await runCommand('sleep 5', { cwd: process.env.HARNESS_HOME!, timeoutMs: 100 });
    expect(r.timedOut).toBe(true);
    expect(r.exit).not.toBe(0);
  });

  it('runs in the given cwd with extra env', async () => {
    const dir = process.env.HARNESS_HOME!;
    const r = await runCommand('pwd -P; echo "$HARNESS_X"', { cwd: dir, timeoutMs: 5000, env: { HARNESS_X: 'set' } });
    expect(r.stdout.trim().split('\n')).toEqual([fs.realpathSync(dir), 'set']);
  });
});

describe('exec run', () => {
  it('records a successful run with its log, stored home-relative', async () => {
    const base = await unitCtx();
    const vault = path.join(process.env.HARNESS_HOME!, '.harness', 'vault');
    const ctx = makeCtx({ cwd: base.cwd, vault });
    await dispatch(unitTool, { action: 'start', source: 'ticket', ref: 'ABC-1' }, ctx);
    const r = await dispatch(execTool, { action: 'run', id: 'ABC-1', command: 'echo hi' }, ctx);
    expect(r.envelope.ok).toBe(true);
    const data = r.envelope.data as { run: string; exit: number; log: string; summary: string; timedOut: boolean };
    expect(data.exit).toBe(0);
    expect(data.timedOut).toBe(false);
    expect(data.summary).toContain('hi');
    const logAbs = expandHome(data.log);
    expect(fs.readFileSync(logAbs, 'utf8')).toContain('hi');
    expect(logAbs.startsWith(path.join(unitDirFor(ctx, 'ABC-1'), 'runs'))).toBe(true);
    const state = stateOf(ctx, 'ABC-1');
    expect(state.runs).toHaveLength(1);
    expect(state.runs[0]).toMatchObject({ id: data.run, command: 'echo hi', exit: 0 });
    expect(state.runs[0]!.log).toBe(`runs/${data.run}.log`);
    expect(path.join(unitDirFor(ctx, 'ABC-1'), state.runs[0]!.log)).toBe(logAbs);
    expect(r.text).toContain('hi');
  });

  it('exec run stores a 300-char summary in the event and keeps the log local', async () => {
    const ctx = await unitCtx();
    const r = await dispatch(execTool, { action: 'run', id: 'ABC-1', command: 'for i in $(seq 1 15); do printf "line-%02d-%s\\n" $i $(printf "x%.0s" $(seq 1 40)); done' }, ctx);
    expect(r.envelope.ok).toBe(true);
    const data = r.envelope.data as { run: string; summary: string; log: string };
    expect(data.summary.length).toBeGreaterThan(300);
    const { events } = readEvents(ctx.vault, eventsDir(ctx.vault, namespaceFor(ctx.cwd), 'ABC-1'));
    const runs = events.filter((e) => e.type === 'run.recorded');
    expect(runs).toHaveLength(1);
    const run = (runs[0]!.data as { run: { summary: string; log: string } }).run;
    expect(run.summary).toHaveLength(300);
    expect(run.summary).toBe(data.summary.slice(-300));
    expect(run.log).toBe(`runs/${data.run}.log`);
    const logAbs = path.join(unitDirFor(ctx, 'ABC-1'), run.log);
    expect(fs.readFileSync(logAbs, 'utf8')).toContain('line-15-');
    expect(logAbs.startsWith(ctx.vault)).toBe(false);
    expect(fs.existsSync(path.join(ctx.vault, namespaceFor(ctx.cwd), 'units', 'ABC-1', 'runs'))).toBe(false);
    const logs = await dispatch(execTool, { action: 'logs', id: 'ABC-1', run: data.run }, ctx);
    expect(logs.text).toContain('line-15-');
  });

  it('long run output keeps its tail in the summary', async () => {
    const ctx = await unitCtx();
    const r = await dispatch(execTool, { action: 'run', id: 'ABC-1', command: 'for i in $(seq 1 15); do printf "line-%02d-%s\\n" $i $(printf "x%.0s" $(seq 1 40)); done' }, ctx);
    const data = r.envelope.data as { summary: string };
    const stored = stateOf(ctx, 'ABC-1').runs[0]!.summary;
    expect(stored).toHaveLength(300);
    expect(stored).toBe(data.summary.slice(-300));
    expect(stored.endsWith('line-15-' + 'x'.repeat(40))).toBe(true);
  });

  it('exec run output with an email is recorded with <email>', async () => {
    const ctx = await unitCtx();
    const r = await dispatch(execTool, { action: 'run', id: 'ABC-1', command: 'echo "sent to jane.doe@acme.io ok"' }, ctx);
    expect(r.envelope.ok).toBe(true);
    const s = stateOf(ctx, 'ABC-1');
    expect(s.runs[0]!.summary).toBe('sent to <email> ok');
    expect(s.history!.at(-1)).toContain('<email>');
    expect(s.history!.join('\n')).not.toContain('jane.doe');
    expect(runGit(['log', '-p', '--all'], ctx.vault)).not.toContain('jane.doe@acme.io');
    // The local log keeps the real output.
    expect(fs.readFileSync(path.join(unitDirFor(ctx, 'ABC-1'), s.runs[0]!.log), 'utf8')).toContain('jane.doe@acme.io');
  });

  it('a credential in run output is still refused', async () => {
    const ctx = await unitCtx();
    const r = await dispatch(execTool, { action: 'run', id: 'ABC-1', command: 'echo "-----BEGIN RSA PRIVATE KEY-----"' }, ctx);
    expect(r.envelope.ok).toBe(false);
    expect(r.envelope.summary).toMatch(/private key/);
    expect(stateOf(ctx, 'ABC-1').runs).toHaveLength(0);
  });

  it('exec logs refuses a recorded log path outside the working directory', async () => {
    const ctx = await unitCtx();
    const at = '2026-09-04T00:00:00.000Z';
    seed(ctx, 'ABC-1', [run({ id: 'evil', command: 'x', exit: 0, summary: '', log: '../../../../etc/hosts', started_at: at, ended_at: at })]);
    const r = await dispatch(execTool, { action: 'logs', id: 'ABC-1', run: 'evil' }, ctx);
    expect(r.envelope.ok).toBe(false);
    expect(r.envelope.summary).toContain('missing');
  });

  it('records a failing exit code and marks the envelope not ok', async () => {
    const ctx = await unitCtx();
    const r = await dispatch(execTool, { action: 'run', id: 'ABC-1', command: 'echo nope 1>&2; exit 2' }, ctx);
    expect(r.envelope.ok).toBe(false);
    expect(r.envelope.data).toMatchObject({ exit: 2, timedOut: false });
    expect((r.envelope.data as { summary: string }).summary).toContain('nope');
    expect(stateOf(ctx, 'ABC-1').runs[0]!.exit).toBe(2);
  });

  it('records a timeout', async () => {
    const ctx = await unitCtx();
    const r = await dispatch(execTool, { action: 'run', id: 'ABC-1', command: 'sleep 5', timeoutMs: 100 }, ctx);
    expect(r.envelope.ok).toBe(false);
    expect(r.envelope.data).toMatchObject({ timedOut: true });
    expect(stateOf(ctx, 'ABC-1').runs[0]!.summary).toMatch(/timed out/i);
  });

  it('runs a named profile command from config', async () => {
    const ctx = await unitCtx({ 'README.md': 'x', '.harness.yaml': 'schema: 1\nrepos:\n  local/__NS__:\n    commands:\n      test: echo config-test\n' });
    const state = stateOf(ctx, 'ABC-1');
    fs.writeFileSync(path.join(ctx.cwd, '.harness.yaml'), `schema: 1\nrepos:\n  "${state.repo}":\n    commands:\n      test: echo config-test\n`);
    const ctx2 = makeCtx({ cwd: ctx.cwd });
    const r = await dispatch(execTool, { action: 'run', id: 'ABC-1', name: 'test' }, ctx2);
    expect(r.envelope.ok).toBe(true);
    expect((r.envelope.data as { summary: string }).summary).toContain('config-test');
    expect(stateOf(ctx2, 'ABC-1').runs[0]!.command).toBe('echo config-test');
    const unknown = await dispatch(execTool, { action: 'run', id: 'ABC-1', name: 'e2e' }, ctx2);
    expect(unknown.envelope.ok).toBe(false);
    expect(unknown.envelope.summary).toContain('e2e');
  });

  it('requires exactly one of name and command', async () => {
    const ctx = await unitCtx();
    const neither = await dispatch(execTool, { action: 'run', id: 'ABC-1' }, ctx);
    expect(neither.envelope.ok).toBe(false);
    expect(neither.envelope.summary).toMatch(/name/);
    expect(neither.envelope.summary).toMatch(/command/);
    const both = await dispatch(execTool, { action: 'run', id: 'ABC-1', name: 'test', command: 'echo' }, ctx);
    expect(both.envelope.ok).toBe(false);
    expect(stateOf(ctx, 'ABC-1').runs).toHaveLength(0);
  });
});

describe('exec commands', () => {
  it('returns inferred commands with evidence when the repo has no config', async () => {
    const ctx = await unitCtx({ 'package.json': JSON.stringify({ scripts: { test: 'vitest run', lint: 'eslint .' } }), 'package-lock.json': '{}' });
    const r = await dispatch(execTool, { action: 'commands', id: 'ABC-1' }, ctx);
    expect(r.envelope.ok).toBe(true);
    const data = r.envelope.data as { inferred: boolean; commands: Record<string, string>; evidence: Record<string, string> };
    expect(data.inferred).toBe(true);
    expect(data.commands.test).toBe('npm test');
    expect(data.commands.lint).toBe('npm run lint');
    expect(data.evidence.test).toContain('scripts.test');
  });

  it('returns configured commands flagged as not inferred', async () => {
    const ctx = await unitCtx();
    const state = stateOf(ctx, 'ABC-1');
    fs.writeFileSync(path.join(ctx.cwd, '.harness.yaml'), `schema: 1\nrepos:\n  "${state.repo}":\n    commands:\n      check: make check\n`);
    const r = await dispatch(execTool, { action: 'commands', id: 'ABC-1' }, makeCtx({ cwd: ctx.cwd }));
    expect(r.envelope.data).toMatchObject({ inferred: false, commands: { check: 'make check' } });
  });
});

describe('exec logs', () => {
  it('returns the tail of a recorded run and fails for an unknown run', async () => {
    const ctx = await unitCtx();
    const run = await dispatch(execTool, { action: 'run', id: 'ABC-1', command: 'for i in 1 2 3 4 5; do echo line$i; done' }, ctx);
    const runId = (run.envelope.data as { run: string }).run;
    const all = await dispatch(execTool, { action: 'logs', id: 'ABC-1', run: runId }, ctx);
    expect(all.envelope.ok).toBe(true);
    expect(all.text).toContain('line1');
    expect(all.text).toContain('line5');
    const tail = await dispatch(execTool, { action: 'logs', id: 'ABC-1', run: runId, tail: 2 }, ctx);
    expect(tail.text).not.toContain('line3');
    expect(tail.text).toContain('line5');
    const missing = await dispatch(execTool, { action: 'logs', id: 'ABC-1', run: 'nope' }, ctx);
    expect(missing.envelope.ok).toBe(false);
  });
});
