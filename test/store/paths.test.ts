import { createHash } from 'node:crypto';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cacheRoot, expandHome, homeRelative, localDirSegment, repoNamespace, unitDir, vaultRoot } from '../../src/store/paths.js';

describe('homeRelative / expandHome', () => {
  it('collapses a path under home to ~/ and expands it back', () => {
    expect(homeRelative('/tmp/h/x', '/tmp/h')).toBe('~/x');
    expect(homeRelative('/tmp/h/a/b.json', '/tmp/h')).toBe('~/a/b.json');
    expect(expandHome('~/x', '/tmp/h')).toBe('/tmp/h/x');
    expect(expandHome(homeRelative('/tmp/h/x', '/tmp/h'), '/tmp/h')).toBe('/tmp/h/x');
  });

  it('maps home itself to ~ and does not collapse sibling prefixes', () => {
    expect(homeRelative('/tmp/h', '/tmp/h')).toBe('~');
    expect(expandHome('~', '/tmp/h')).toBe('/tmp/h');
    expect(homeRelative('/tmp/hh/x', '/tmp/h')).toBe('/tmp/hh/x');
  });

  it('passes non-home paths through unchanged', () => {
    expect(homeRelative('/var/lib/x', '/tmp/h')).toBe('/var/lib/x');
    expect(expandHome('/var/lib/x', '/tmp/h')).toBe('/var/lib/x');
    expect(expandHome('relative/x', '/tmp/h')).toBe('relative/x');
  });

  it('defaults home to HARNESS_HOME', () => {
    const home = process.env.HARNESS_HOME!;
    expect(homeRelative(path.join(home, 'k'))).toBe('~/k');
    expect(expandHome('~/k')).toBe(path.join(home, 'k'));
  });
});

describe('vaultRoot', () => {
  it('prefers HARNESS_VAULT', () => {
    expect(vaultRoot({ HARNESS_VAULT: '/v1', HARNESS_HOME: '/h' }, '/v2')).toBe('/v1');
  });

  it('then the configured team path, expanding ~', () => {
    expect(vaultRoot({ HARNESS_HOME: '/h' }, '/v2')).toBe('/v2');
    expect(vaultRoot({ HARNESS_HOME: '/h' }, '~/store')).toBe('/h/store');
  });

  it('then ~/.harness/team under HARNESS_HOME', () => {
    expect(vaultRoot({ HARNESS_HOME: '/h' })).toBe('/h/.harness/team');
    expect(vaultRoot({ HARNESS_HOME: '/h' }, null)).toBe('/h/.harness/team');
  });

  it('reads process.env by default', () => {
    expect(vaultRoot()).toBe(process.env.HARNESS_VAULT);
  });
});

describe('repoNamespace', () => {
  it('derives host/owner/name from ssh and https remotes', () => {
    expect(repoNamespace('git@github.com:o/n.git', 'n')).toBe('github.com/o/n'); // harness-lint: allow
    expect(repoNamespace('https://github.com/o/n.git', 'n')).toBe('github.com/o/n'); // harness-lint: allow
    expect(repoNamespace('https://github.com/o/n', 'n')).toBe('github.com/o/n'); // harness-lint: allow
    expect(repoNamespace('ssh://git@example.test:2222/o/n.git', 'n')).toBe('example.test/o/n');
    expect(repoNamespace('https://user@example.test/group/sub/n.git', 'n')).toBe('example.test/group/sub/n');
  });

  it('falls back to local/<dir> without a remote or with an unparseable one', () => {
    expect(repoNamespace(null, 'dir')).toBe('local/dir');
    expect(repoNamespace('', 'dir')).toBe('local/dir');
    expect(repoNamespace('not a url', 'dir')).toBe('local/dir');
  });
});

describe('unitDir', () => {
  it('joins vault, namespace, units and id', () => {
    expect(unitDir('/v', 'example.test/o/n', 'ABC-1')).toBe('/v/example.test/o/n/units/ABC-1');
  });
});

describe('cacheRoot', () => {
  it('is HARNESS_CACHE, else a sibling of the local root', () => {
    expect(cacheRoot({ HARNESS_CACHE: '/c', HARNESS_HOME: '/h' })).toBe('/c');
    expect(cacheRoot({ HARNESS_HOME: '/h' })).toBe('/h/.harness/cache');
    expect(cacheRoot({ HARNESS_HOME: '/h', HARNESS_LOCAL: '/x/local' })).toBe('/x/cache');
  });
});

describe('localDirSegment', () => {
  const DOC_SEGMENT = /^[A-Za-z0-9._-]+$/;
  const h6 = (raw: string) => createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 6);

  it('keeps a name that is already a slug and hashes a lossy one', () => {
    expect(localDirSegment('proj')).toBe('proj');
    expect(localDirSegment('My Repo+2')).toBe(`my-repo-2-${h6('My Repo+2')}`);
    expect(localDirSegment('+++')).toBe(`repo-${h6('+++')}`);
  });

  it('non-Latin folder names get distinct namespaces', () => {
    const segs = ['日本', 'Проект', '+++'].map(localDirSegment);
    expect(new Set(segs).size).toBe(3);
    for (const seg of segs) expect(seg).toMatch(DOC_SEGMENT);
  });

  it('case and punctuation variants do not collide', () => {
    const segs = ['My Repo', 'my-repo', 'my_repo'].map(localDirSegment);
    expect(new Set(segs).size).toBe(3);
    expect(localDirSegment('my-repo')).toBe('my-repo');
    for (const seg of segs) expect(seg).toMatch(DOC_SEGMENT);
  });
});
