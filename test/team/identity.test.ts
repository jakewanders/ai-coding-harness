import { createHash } from 'node:crypto';
import os from 'node:os';
import { describe, expect, it } from 'vitest';
import { IdentityError, resolveActor } from '../../src/team/identity.js';
import { makeRepo, runGit } from '../helpers/git.js';
import { makeTmpDir } from '../helpers/tmp.js';

const ISOLATED = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

function repoWith(email: string | null, name: string | null): string {
  const repo = makeRepo({ 'a.txt': 'x' });
  if (email) runGit(['config', 'user.email', email], repo);
  else runGit(['config', '--unset', 'user.email'], repo);
  if (name) runGit(['config', 'user.name', name], repo);
  else runGit(['config', '--unset', 'user.name'], repo);
  return repo;
}

describe('resolveActor', () => {
  it('uses git user.email and user.name', () => {
    const repo = repoWith('jo@example.test', 'Jo Park');
    expect(resolveActor(repo, ISOLATED)).toMatchObject({ email: 'jo@example.test', name: 'Jo Park' });
  });

  it('HARNESS_IDENTITY overrides the email', () => {
    const repo = repoWith('jo@example.test', 'Jo Park');
    expect(resolveActor(repo, { ...ISOLATED, HARNESS_IDENTITY: 'sam@example.test' }).email).toBe('sam@example.test');
  });

  it('treats an empty HARNESS_IDENTITY as unset', () => {
    const repo = repoWith('jo@example.test', 'Jo Park');
    expect(resolveActor(repo, { ...ISOLATED, HARNESS_IDENTITY: '  ' }).email).toBe('jo@example.test');
  });

  it('falls back to the email local part for the name', () => {
    const repo = repoWith('jo@example.test', null);
    expect(resolveActor(repo, ISOLATED).name).toBe('jo');
  });

  it('missing email names the fix', () => {
    const repo = repoWith(null, null);
    const env = { ...ISOLATED, XDG_CONFIG_HOME: makeTmpDir('harness-xdg') };
    expect(() => resolveActor(repo, env)).toThrow(/git config --global user\.email you@example\.com/);
    expect(() => resolveActor(repo, env)).toThrow(IdentityError);
  });

  it('takes the agent from HARNESS_SESSION_ID, else the parent pid', () => {
    const repo = repoWith('jo@example.test', 'Jo');
    expect(resolveActor(repo, { ...ISOLATED, HARNESS_SESSION_ID: 'sess-1' }).agent).toBe('sess-1');
    expect(resolveActor(repo, ISOLATED).agent).toBe(`pid-${process.ppid}`);
  });

  it('derives machine from the hostname hash', () => {
    const repo = repoWith('jo@example.test', 'Jo');
    const expected = createHash('sha256').update(os.hostname()).digest('hex').slice(0, 8);
    expect(resolveActor(repo, ISOLATED).machine).toBe(expected);
  });
});
