import { describe, expect, it } from 'vitest';
import { inferProfile } from '../../src/config/infer.js';
import { dispatch, type ToolDef } from '../../src/registry/tools.js';
import { proposeRepoConfig } from '../../src/system/doctor.js';
import { namespaceFor } from '../../src/store/units.js';
import type { Actor } from '../../src/team/identity.js';
import { specTool } from '../../src/tools/spec.js';
import { unitTool } from '../../src/tools/unit.js';
import { confirmationOf } from '../helpers/claims.js';
import { makeCtx } from '../helpers/ctx.js';
import { makeRepo, runGit } from '../helpers/git.js';
import { makeTmpDir } from '../helpers/tmp.js';
import { loaded } from '../helpers/units.js';

const ada: Actor = { email: 'ada@example.com', name: 'Ada', agent: 'ada-session-1', machine: 'm1' };
const bob: Actor = { email: 'bob@example.com', name: 'Bob', agent: 'bob-session-1', machine: 'm2' };

/** One person's checkout, with their own machine-local data and the shared store. */
function checkout(remote: string, actor: Actor) {
  return makeCtx({ cwd: makeRepo({ 'README.md': 'x\n' }, { remote }), actor, env: { ...process.env, HARNESS_LOCAL: makeTmpDir('remote-local') } });
}

describe('a unit in a repo with an odd remote url', () => {
  it.each([
    ['https://acme@dev.azure.com/acme/My%20Project/_git/web', 'git@ssh.dev.azure.com:v3/acme/My%20Project/web'],
    ['https://acme.visualstudio.com/DefaultCollection/My%20Project/_git/web', 'https://dev.azure.com/acme/My%20Project/_git/web'],
    ['git@ssh.dev.azure.com:v3/acme/web/web', 'https://dev.azure.com/acme/_git/web'],
    ['https://git.sr.ht/~ada/web', 'git@git.sr.ht:~ada/web'],
  ])('started from %s is shared with a checkout of %s', async (first, second) => {
    const a = checkout(first, ada);
    const ok = async (tool: ToolDef, params: Record<string, unknown>) => {
      const r = await dispatch(tool, params, a);
      expect(r.envelope.ok, r.text).toBe(true);
    };
    await ok(unitTool, { action: 'start', source: 'ticket', ref: 'RM-1', text: 'the ticket text' });
    await ok(specTool, { action: 'pin', id: 'RM-1', text: 'the pinned text' });

    const unit = loaded(a, 'RM-1');
    expect(unit.state.source.pinned).toBe(true);
    expect(unit.state.docs?.['source.md']).toContain(`${namespaceFor(a.cwd)}/units/RM-1/docs/`);

    const b = checkout(second, bob);
    expect(namespaceFor(b.cwd)).toBe(namespaceFor(a.cwd));
    const shown = await dispatch(specTool, { action: 'get', id: 'RM-1' }, b);
    expect(shown.envelope.data).toMatchObject({ source: { pinned: true, text: 'the pinned text' } });
    const asked = confirmationOf(await dispatch(unitTool, { action: 'start', source: 'ticket', ref: 'RM-1', text: 'the ticket text' }, b));
    expect(asked.warnings.map((w) => w.code)).toEqual(['claimed_by_other']);
  });
});

describe('doctor and the tools', () => {
  it.each([
    'https://dev.azure.com/org/project/_git/repo',
    'https://org@dev.azure.com/org/project/_git/repo',
    'git@ssh.dev.azure.com:v3/org/project/repo',
    'ssh://git@ssh.dev.azure.com/v3/org/project/repo',
    'https://org.visualstudio.com/project/_git/repo',
    'https://org.visualstudio.com/DefaultCollection/project/_git/repo',
    'org@vs-ssh.visualstudio.com:v3/org/project/repo',
    'https://dev.azure.com/org/_git/repo',
    'https://dev.azure.com/org/My%20Project/_git/repo',
    'https://git.sr.ht/~ada/web',
    'git@git.sr.ht:~ada/web',
    'https://user:s3cr3t@example.test/o/r.git?token=s3cr3t',
    'user:s3cr3t@example.test:o/r.git',
  ])('agree on the namespace of %s', (url) => {
    const repo = makeRepo({ a: '1' }, { remote: url });
    expect(runGit(['remote', 'get-url', 'origin'], repo)).toBe(url);
    const profile = inferProfile(repo);
    const ns = namespaceFor(repo);
    expect(profile.namespace).toBe(ns);
    expect(proposeRepoConfig(profile)).toContain(`${ns}:`);
    for (const seg of ns.split('/')) expect(seg).toMatch(/^(?!\.)[A-Za-z0-9._-]+$/);
    expect(ns).not.toContain('s3cr3t');
  });
});
