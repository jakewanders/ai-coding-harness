import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { inferProfile } from '../../src/config/infer.js';
import { runPreBash } from '../../src/hooks/guards.js';
import { dispatch, type ToolContext } from '../../src/registry/tools.js';
import { canonicalNamespace, localDirSegment, repoNamespace } from '../../src/store/paths.js';
import { namespaceFor } from '../../src/store/units.js';
import { readSharedDoc } from '../../src/store/workdir.js';
import type { Actor } from '../../src/team/identity.js';
import { digestTool } from '../../src/tools/digest.js';
import { evidenceTool } from '../../src/tools/evidence.js';
import { execTool } from '../../src/tools/exec.js';
import { ledgerTool } from '../../src/tools/ledger.js';
import { recallTool } from '../../src/tools/recall.js';
import { specTool } from '../../src/tools/spec.js';
import { systemTool } from '../../src/tools/system.js';
import { unitTool } from '../../src/tools/unit.js';
import { vcsTool } from '../../src/tools/vcs.js';
import { confirmationOf } from '../helpers/claims.js';
import { makeCtx, repoRoot } from '../helpers/ctx.js';
import { makeRepo, runGit } from '../helpers/git.js';
import { makeTmpDir } from '../helpers/tmp.js';
import { moveTo, stateOf } from '../helpers/units.js';
import { T0, ada, bob, ok } from '../helpers/world.js';

// One repo is one namespace, whatever the letter case of its remote or of a typed namespace (R51).

const NS = 'example.test/acme/web';
const TYPED = 'Example.TEST/Acme/Web';

const urls = [
  'https://example.test/acme/web.git',
  'https://Example.TEST/acme/web',
  'https://example.test/Acme/web.git/',
  'https://user@example.test/acme/Web.GIT',
  'HTTPS://example.test/ACME/WEB.Git',
  'git@example.test:acme/web.git',
  'git@Example.Test:Acme/Web.GIT',
  'git@example.test:acme/web.GIT/',
  'ssh://git@example.test/acme/web.git',
  'ssh://git@EXAMPLE.test:2222/Acme/WEB.gIt',
];

describe('namespace derivation', () => {
  it.each(urls)('%s gives the one namespace', (url) => {
    expect(repoNamespace(url, 'web')).toBe(NS);
  });

  it('lower-cases every level of a nested path', () => {
    expect(repoNamespace('https://example.test/Group/Sub/Web.GIT', 'web')).toBe('example.test/group/sub/web');
  });

  it('inferProfile and namespaceFor agree on a mixed-case remote', () => {
    const repo = makeRepo({}, { remote: 'git@Example.Test:Acme/Web.GIT' });
    expect(namespaceFor(repo)).toBe(NS);
    expect(inferProfile(repo).namespace).toBe(NS);
  });

  it('canonicalNamespace lower-cases, and leaves a local namespace as it was', () => {
    expect(canonicalNamespace(TYPED)).toBe(NS);
    const folders = ['my-repo', 'My-Repo', 'MY-REPO', 'My Repo'];
    const local = folders.map((f) => repoNamespace(null, localDirSegment(f)));
    expect(local.map(canonicalNamespace)).toEqual(local);
    expect(new Set(local).size).toBe(folders.length);
  });
});

describe('two clones that differ only in letter case', () => {
  /** One person's clone and machine, sharing the team store. */
  function clone(url: string, actor: Actor, min: number): ToolContext {
    const cwd = makeRepo({ 'README.md': 'x\n' }, { remote: url });
    const env = { ...process.env, HARNESS_LOCAL: path.join(makeTmpDir('harness-machine'), 'local') };
    return makeCtx({ cwd, env, actor, now: () => new Date(T0 + min * 60_000) });
  }

  it('share units, claims, docs, ledger and recall', async () => {
    const a = clone('git@Example.test:Acme/Web.git', ada, 0);
    const b = clone('https://example.test/acme/web.GIT', bob, 1);
    const clean = () => expect(runGit(['status', '--porcelain', '--untracked-files=all'], a.vault)).toBe('');

    await ok(unitTool, { action: 'start', source: 'ticket', ref: 'NC-1', text: 'Export orders as CSV' }, a);
    clean();

    const listed = await ok(unitTool, { action: 'list' }, b);
    expect(listed.envelope.data).toMatchObject({ namespace: NS, units: [{ id: 'NC-1' }] });

    const asked = confirmationOf(await dispatch(unitTool, { action: 'claim', id: 'NC-1' }, b));
    expect(asked.warnings.map((w) => w.code)).toEqual(['claimed_by_other']);
    await ok(unitTool, { action: 'claim', id: 'NC-1', acknowledge: asked.acknowledge }, b);
    expect(stateOf(a, 'NC-1').claim?.email).toBe(bob.email);

    await ok(specTool, { action: 'record', id: 'NC-1', title: 'CSV export', body: 'Stream the orders.' }, b);
    expect(readSharedDoc(a.vault, stateOf(a, 'NC-1'), 'requirement.md')).toContain('Stream the orders.');
    clean();

    await ok(ledgerTool, { action: 'add', kind: 'ask', text: 'keep the header row' }, a);
    await ok(ledgerTool, { action: 'add', repo: TYPED, kind: 'landing', text: 'streaming writer' }, b);
    for (const [ctx, repo] of [[a, undefined], [b, undefined], [a, TYPED], [b, NS.toUpperCase()]] as const) {
      const r = await ok(ledgerTool, { action: 'list', repo }, ctx);
      const data = r.envelope.data as { repo: string; entries: Array<{ text: string; repo: string }> };
      expect(data.repo).toBe(NS);
      expect(data.entries.map((e) => [e.text, e.repo]).sort()).toEqual([['keep the header row', NS], ['streaming writer', NS]]);
    }
    clean();

    await ok(digestTool, { action: 'write', id: 'NC-1', summary: 'Orders export as CSV.', decisions: ['Streaming writer'] }, b);
    for (const [ctx, repo] of [[a, TYPED], [b, NS], [a, NS.toUpperCase()]] as const) {
      const r = await ok(recallTool, { action: 'search', query: 'streaming', repo }, ctx);
      expect(r.envelope.data).toMatchObject({ hits: [{ id: 'NC-1', repo: NS }] });
    }
    clean();
  });
});

describe('repos keys typed in another case', () => {
  async function configured() {
    const kits = makeTmpDir('harness-case-kits');
    fs.mkdirSync(path.join(kits, 'k', 'docs'), { recursive: true });
    fs.writeFileSync(path.join(kits, 'k', 'kit.yaml'), 'docs:\n  - path: docs/api.md\n    tags: [api]\n');
    fs.writeFileSync(path.join(kits, 'k', 'docs', 'api.md'), 'api\n');
    fs.writeFileSync(
      process.env.HARNESS_CONFIG!,
      [
        'schema: 1',
        'kits: [k]',
        'repos:',
        `  ${TYPED}:`,
        '    base_branch: trunk',
        '    tags: [api]',
        '    commands: { check: profile-check, e2e: profile-e2e }',
        '    capabilities: { browser_ui: true, isolation: branch }',
        '',
      ].join('\n'),
    );
    const cwd = makeRepo({ 'README.md': 'x\n' }, { remote: 'https://example.test/acme/WEB.git' });
    runGit(['branch', 'trunk'], cwd);
    const ctx = makeCtx({ cwd, env: { ...process.env, HARNESS_KIT_PATHS: kits } });
    await ok(unitTool, { action: 'start', source: 'ticket', ref: 'NC-2' }, ctx);
    return ctx;
  }

  it('unit start takes base_branch from the profile', async () => {
    const ctx = await configured();
    expect(stateOf(ctx, 'NC-2')).toMatchObject({ repo: NS, base_branch: 'trunk' });
  });

  it('exec and the build gate take the commands', async () => {
    const ctx = await configured();
    const r = await ok(execTool, { action: 'commands', id: 'NC-2' }, ctx);
    expect(r.envelope.data).toMatchObject({ inferred: false, commands: { check: 'profile-check' } });
    const gate = await dispatch(evidenceTool, { action: 'check', id: 'NC-2', gate: 'check_command_green' }, ctx);
    expect(gate.text).toContain('profile-check');
  });

  it('briefs take commands, capabilities and the docs picked by tag', async () => {
    const ctx = await configured();
    const build = await ok(unitTool, { action: 'brief', id: 'NC-2', stage: 'build' }, ctx);
    expect(build.text).toContain('- check: `profile-check`');
    expect(build.text).toContain('browser_ui: true');
    expect(build.text).toContain('docs/api.md');
    const walk = await ok(unitTool, { action: 'brief', id: 'NC-2', stage: 'walkthrough' }, ctx);
    expect(walk.text).toContain('profile-e2e');
  });

  it('review asks for the column the capability requires', async () => {
    const ctx = await configured();
    moveTo(ctx, 'NC-2', 'review');
    const r = await dispatch(evidenceTool, { action: 'synthesize', id: 'NC-2' }, ctx);
    expect((r.envelope.data as { missing_columns: string[] }).missing_columns).toContain('browser');
  });

  it('vcs takes the isolation and the hooks take browser_ui', async () => {
    const ctx = await configured();
    const r = await ok(vcsTool, { action: 'worktree', id: 'NC-2' }, ctx);
    expect(r.envelope.data).toMatchObject({ isolation: 'branch', worktree: null });
    moveTo(ctx, 'NC-2', 'review');
    const hook = await runPreBash(
      { event: 'pre-bash', command: 'harness unit advance NC-2', cwd: ctx.cwd },
      { env: ctx.env, now: ctx.now, config: ctx.config, vault: ctx.vault },
    );
    expect(hook.messages.join('\n')).toContain('leaving review for walkthrough');
  });

  it('doctor proposes the lower-case key and provenance reports it', async () => {
    const ctx = await configured();
    const proposal = await ok(systemTool, { action: 'config', mode: 'propose' }, { ...ctx, root: repoRoot });
    expect(proposal.text).toContain(`${NS}:`);
    const merged = await ok(systemTool, { action: 'config', mode: 'merged' }, ctx);
    expect(merged.envelope.data).toMatchObject({ provenance: { [`repos.${NS}.base_branch`]: 'user' } });
  });

  it('system config write refuses two keys that differ only in case', async () => {
    const ctx = await configured();
    const yaml = `schema: 1\nrepos:\n  ${NS}: {}\n  ${TYPED}: {}\n`;
    const r = await dispatch(systemTool, { action: 'config', mode: 'write', yaml }, ctx);
    expect(r.envelope.ok).toBe(false);
    expect(r.text).toContain(TYPED);
    expect(fs.existsSync(path.join(ctx.cwd, '.harness.yaml'))).toBe(false);
  });
});
