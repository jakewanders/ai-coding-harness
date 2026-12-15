import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { HarnessConfigSchema } from '../../src/config/schema.js';
import { VERSION } from '../../src/index.js';
import { dispatch } from '../../src/registry/tools.js';
import { ensureStore, withWriteLock } from '../../src/store/log.js';
import { toolNamespace } from '../../src/store/namespace.js';
import { runDoctor, type DoctorReport } from '../../src/system/doctor.js';
import { fetchStampFile } from '../../src/team/sync.js';
import { systemTool } from '../../src/tools/system.js';
import type { ToolContext } from '../../src/registry/tools.js';
import { makeCtx } from '../helpers/ctx.js';
import { makeRepo } from '../helpers/git.js';
import { makeTeam, teamGit } from '../helpers/team.js';

function nodeRepo(extra: Record<string, string> = {}) {
  return makeRepo({
    'package.json': JSON.stringify({ name: 'x', scripts: { test: 'vitest run', lint: 'eslint .', typecheck: 'tsc --noEmit' } }),
    'package-lock.json': '{}',
    ...extra,
  });
}

describe('system doctor', () => {
  it('reports inference with evidence, layers, roles, kits, vault and build health, and proposes valid YAML', async () => {
    const repo = nodeRepo();
    const ctx = makeCtx({ cwd: repo });
    const r = await dispatch(systemTool, { action: 'doctor' }, ctx);
    expect(r.envelope.ok).toBe(true);
    const data = r.envelope.data as {
      profile: { namespace: string; guesses: Array<{ field: string; value: string; evidence: string }> };
      layers: Array<{ name: string; ok: boolean }>;
      roles: Record<string, unknown>;
      kits: unknown[];
      environments: unknown[];
      team: DoctorReport['team'];
      build: { dist: boolean; version: string | null; matches: boolean };
      proposed_repo_config: string;
      errors: unknown[];
    };
    expect(data.profile.guesses.find((g) => g.field === 'commands.test')).toMatchObject({ value: 'npm test' });
    expect(data.profile.guesses.find((g) => g.field === 'commands.lint')!.evidence).toContain('scripts.lint');
    expect(data.layers.map((l) => l.name)).toEqual(['defaults', 'user', 'repo']);
    expect(data.roles.tracker).toBe('unwired');
    expect(data.kits).toEqual([]);
    expect(data.team).toMatchObject({ store: false, remote: null, notJoined: false, pending: 0, lastFetch: null, lockHeld: false, syncRefusal: null });
    expect(data.team.path.length).toBeGreaterThan(0);
    expect(data.build).toMatchObject({ dist: true, matches: true });
    expect(data.build.version).toBe(VERSION);
    const proposed = parseYaml(data.proposed_repo_config) as Record<string, unknown>;
    expect(HarnessConfigSchema.safeParse(proposed).success).toBe(true);
    expect(proposed.schema).toBe(1);
    const repos = proposed.repos as Record<string, { base_branch: string; commands: Record<string, string>; constraints: { package_manager: string } }>;
    expect(repos[data.profile.namespace]).toMatchObject({ base_branch: 'main', commands: { test: 'npm test', lint: 'npm run lint', typecheck: 'npm run typecheck' }, constraints: { package_manager: 'npm' } });
    expect(r.text).toContain('npm test');
    expect(r.text).toContain('scripts.test');
    expect(r.text).toContain('## Team');
    expect(r.text).toMatch(/dist/);
    ensureStore(ctx.vault);
    const again = (await dispatch(systemTool, { action: 'doctor' }, ctx)).envelope.data as { team: DoctorReport['team'] };
    expect(again.team).toMatchObject({ store: true, remote: null, notJoined: false });
  });

  it('surfaces config errors and never writes anything', async () => {
    const repo = nodeRepo({ '.harness.yaml': 'schema: 1\nrepos:\n  x:\n    bogus: 1\n' });
    const before = fs.readdirSync(repo).sort();
    const r = await dispatch(systemTool, { action: 'doctor' }, makeCtx({ cwd: repo }));
    expect((r.envelope.data as { errors: Array<{ path: string }> }).errors[0]!.path).toBe('repos.x.bogus');
    expect(r.text).toContain('repos.x.bogus');
    expect(fs.readdirSync(repo).sort()).toEqual(before);
  });
});

/** A ctx on a checkout with no origin, in team mode (team.remote set) on the store `vault`. */
function teamCtx(vault: string, remote: string, cwd = nodeRepo()): ToolContext {
  const base = makeCtx({ cwd, vault });
  return { ...base, config: { ...base.config, config: { ...base.config.config, team: { ...base.config.config.team, remote } } } };
}

describe('system doctor: team', () => {
  it('doctor reports team remote, identity, pending and lock', async () => {
    const { machines } = makeTeam(1);
    const root = machines[0]!;
    teamGit(root, '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'local only');
    teamGit(root, 'remote', 'set-url', 'origin', 'https://ada:s3cretTok3n@example.test/acme/harness-team.git');
    fs.writeFileSync(fetchStampFile(root), String(Date.parse('2026-12-15T10:00:00.000Z')));
    const ctx = teamCtx(root, 'https://ada:s3cretTok3n@example.test/acme/harness-team.git');

    const report = runDoctor(ctx);
    expect(report.team).toMatchObject({
      store: true,
      remote: 'https://***@example.test/acme/harness-team.git',
      notJoined: false,
      identity: { email: 'harness@example.test', name: 'Harness Test' },
      pending: 1,
      lastFetch: '2026-12-15T10:00:00.000Z',
      lockHeld: false,
      syncRefusal: null,
    });
    expect(withWriteLock(root, () => runDoctor(ctx)).team.lockHeld).toBe(true);

    const r = await dispatch(systemTool, { action: 'doctor' }, ctx);
    expect(r.text).toContain('## Team');
    expect(r.text).toContain('remote: https://***@example.test/acme/harness-team.git');
    expect(r.text).toContain('Harness Test <harness@example.test>');
    expect(r.text).toMatch(/1 change not synced yet/);
    expect(r.text).toContain('2026-12-15T10:00:00.000Z');
    expect(JSON.stringify(r.envelope)).not.toContain('s3cretTok3n');
    expect(r.text).not.toContain('s3cretTok3n');
  });

  it('names a missing identity with its fix', async () => {
    const vault = path.join(makeCtx().vault, 'none');
    const ctx = { ...makeCtx({ vault, env: { ...process.env, HARNESS_IDENTITY: '', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } }), actor: undefined };
    expect(runDoctor(ctx).team.identity).toEqual({ email: null, name: null });
    const r = await dispatch(systemTool, { action: 'doctor' }, ctx);
    expect(r.text).toContain('git config --global user.email you@example.com');
    expect(r.text).toContain('store: ');
    expect(r.text).toContain('(none yet)');
  });

  it('reports a sync refusal', async () => {
    const { remote, machines } = makeTeam(1);
    const root = machines[0]!;
    const tree = teamGit(root, 'mktree');
    const orphan = teamGit(root, '-c', 'user.name=x', '-c', 'user.email=x@example.test', 'commit-tree', tree, '-m', 'rewritten');
    teamGit(root, 'update-ref', 'refs/harness/incoming/main', orphan);
    const ctx = teamCtx(root, remote);
    expect(runDoctor(ctx).team.syncRefusal).toMatch(/history was rewritten upstream/);
    const r = await dispatch(systemTool, { action: 'doctor' }, ctx);
    expect(r.text).toMatch(/sync is stuck: refused: the team repo's history was rewritten upstream/);
    // final wave A5: a stuck sync is not healthy
    expect(r.envelope.ok).toBe(false);
    expect(r.envelope.summary).toMatch(/sync is stuck/);
  });

  it('says a configured team remote with no origin here is not joined, and proposes the key the tools use', async () => {
    const vault = path.join(makeCtx().vault, 'solo-store');
    ensureStore(vault);
    const ctx = teamCtx(vault, 'git@example.test:acme/harness-team.git');
    const report = runDoctor(ctx);
    expect(report.team).toMatchObject({ store: true, remote: null, notJoined: true, pending: 0 });
    const ns = toolNamespace(ctx);
    expect(ns).toMatch(/^local\/[0-9a-f]{8}\//);
    expect(report.profile.namespace).toBe(ns);
    expect(Object.keys((parseYaml(report.proposed_repo_config) as { repos: Record<string, unknown> }).repos)).toEqual([ns]);
    const r = await dispatch(systemTool, { action: 'doctor' }, ctx);
    expect(r.text).toMatch(/not joined/);
    expect(r.text).toContain('harness team join git@example.test:acme/harness-team.git');
    // final wave A5: a configured team remote this machine has not joined is not healthy
    expect(r.envelope.ok).toBe(false);
    expect(r.envelope.summary).toMatch(/not joined/);
  });
});

describe('system config', () => {
  it('merged shows the effective config with a provenance map', async () => {
    const repo = nodeRepo({ '.harness.yaml': 'schema: 1\nprotected_branches: [main, develop]\nrepos:\n  "local/x":\n    base_branch: develop\n' });
    fs.writeFileSync(process.env.HARNESS_CONFIG!, 'schema: 1\nteam:\n  path: ~/custom-vault\n');
    const r = await dispatch(systemTool, { action: 'config', mode: 'merged' }, makeCtx({ cwd: repo }));
    expect(r.envelope.ok).toBe(true);
    const data = r.envelope.data as { config: Record<string, unknown>; provenance: Record<string, string> };
    expect((data.config.team as { path: string }).path).toBe('~/custom-vault');
    expect(data.provenance['team.path']).toBe('user');
    expect(data.provenance['protected_branches']).toBe('repo');
    expect(data.provenance['repos.local/x.base_branch']).toBe('repo');
    expect(data.provenance['team.remote']).toBe('defaults');
    expect(data.provenance['team.poll_seconds']).toBe('defaults');
    expect(r.text).toContain('team.path');
  });

  it('propose returns the doctor proposal; write refuses to overwrite without the flag and writes when allowed', async () => {
    const repo = nodeRepo();
    const ctx = makeCtx({ cwd: repo });
    const propose = await dispatch(systemTool, { action: 'config', mode: 'propose' }, ctx);
    expect(propose.envelope.ok).toBe(true);
    const yaml = (propose.envelope.data as { yaml: string }).yaml;
    expect(parseYaml(yaml)).toMatchObject({ schema: 1 });
    const noYaml = await dispatch(systemTool, { action: 'config', mode: 'write' }, ctx);
    expect(noYaml.envelope.ok).toBe(false);
    const first = await dispatch(systemTool, { action: 'config', mode: 'write', yaml }, ctx);
    expect(first.envelope.ok).toBe(true);
    expect(fs.readFileSync(path.join(repo, '.harness.yaml'), 'utf8')).toBe(yaml);
    const refused = await dispatch(systemTool, { action: 'config', mode: 'write', yaml: 'schema: 1\nkits: []\n' }, ctx);
    expect(refused.envelope.ok).toBe(false);
    expect(refused.envelope.summary).toMatch(/overwrite/);
    expect(fs.readFileSync(path.join(repo, '.harness.yaml'), 'utf8')).toBe(yaml);
    const forced = await dispatch(systemTool, { action: 'config', mode: 'write', yaml: 'schema: 1\nkits: []\n', overwrite: true }, ctx);
    expect(forced.envelope.ok).toBe(true);
    expect(fs.readFileSync(path.join(repo, '.harness.yaml'), 'utf8')).toBe('schema: 1\nkits: []\n');
    const invalid = await dispatch(systemTool, { action: 'config', mode: 'write', yaml: 'schema: 1\nrepos:\n  x:\n    bogus: 1\n', overwrite: true }, ctx);
    expect(invalid.envelope.ok).toBe(false);
    expect(fs.readFileSync(path.join(repo, '.harness.yaml'), 'utf8')).toBe('schema: 1\nkits: []\n');
  });
});

describe('system infer', () => {
  it('infer exposes the profile guesses', async () => {
    const r = await dispatch(systemTool, { action: 'infer' }, makeCtx({ cwd: nodeRepo() }));
    expect(r.envelope.ok).toBe(true);
    expect((r.envelope.data as { guesses: Array<{ field: string }> }).guesses.map((g) => g.field)).toContain('package_manager');
  });
});
