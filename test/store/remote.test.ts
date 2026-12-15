import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { canonicalNamespace, repoNamespace } from '../../src/store/paths.js';

const FALLBACK = 'local/dir';
/** Every remote any test here derives a namespace from, for the canonical-form check at the end. */
const derived = new Set<string>();
const ns = (url: string) => {
  derived.add(url);
  return repoNamespace(url, 'dir');
};
/** A segment that had to be rewritten: its slug plus a hash of the decoded, lowercased value. */
const hashed = (slug: string, decoded: string) =>
  `${slug}-${createHash('sha256').update(decoded.toLowerCase(), 'utf8').digest('hex').slice(0, 6)}`;

const spaced = hashed('my-project', 'My Project');
const ada = hashed('ada', '~ada');
const AZURE = 'dev.azure.com/org/project/repo';

describe('repoNamespace: canonical forms', () => {
  it.each([
    'https://dev.azure.com/org/project/_git/repo',
    'https://org@dev.azure.com/org/project/_git/repo',
    'https://org:pat@dev.azure.com/org/project/_git/repo',
    'https://dev.azure.com/org/project/_git/repo/',
    'HTTPS://Dev.Azure.Com/org/project/_git/repo',
    'https://dev.azure.com/org/DefaultCollection/project/_git/repo',
    'git@ssh.dev.azure.com:v3/org/project/repo',
    'ssh://git@ssh.dev.azure.com/v3/org/project/repo',
    'ssh://git@ssh.dev.azure.com:22/v3/org/project/repo',
    'https://org.visualstudio.com/project/_git/repo',
    'https://user:pat@org.visualstudio.com/project/_git/repo',
    'https://org.visualstudio.com/DefaultCollection/project/_git/repo',
    'https://ORG.visualstudio.com/defaultcollection/project/_git/repo',
    'org@vs-ssh.visualstudio.com:v3/org/project/repo',
    'ssh://org@vs-ssh.visualstudio.com/v3/org/project/repo',
  ])('%s is one repo', (url) => {
    expect(ns(url)).toBe(AZURE);
  });

  it.each([
    'https://dev.azure.com/org/_git/repo',
    'https://org@dev.azure.com/org/_git/repo',
    'https://dev.azure.com/org/repo/_git/repo',
    'git@ssh.dev.azure.com:v3/org/repo/repo',
    'https://org.visualstudio.com/_git/repo',
    'https://org.visualstudio.com/DefaultCollection/_git/repo',
  ])('%s takes the project name from the repo', (url) => {
    expect(ns(url)).toBe('dev.azure.com/org/repo/repo');
  });

  it.each([
    'https://dev.azure.com/acme/My%20Project/_git/web',
    'https://dev.azure.com/acme/My Project/_git/web',
    'git@ssh.dev.azure.com:v3/acme/My%20Project/web',
    'git@ssh.dev.azure.com:v3/acme/My Project/web',
    'https://acme.visualstudio.com/My%20Project/_git/web',
    'acme@vs-ssh.visualstudio.com:v3/acme/My%20Project/web',
  ])('%s has one spaced-project namespace', (url) => {
    expect(ns(url)).toBe(`dev.azure.com/acme/${spaced}/web`);
  });

  it('rewrites a spaced repo the same way when it also names the project', () => {
    expect(ns('https://dev.azure.com/acme/_git/My%20Project')).toBe(`dev.azure.com/acme/${spaced}/${spaced}`);
  });

  it.each([
    'https://git.sr.ht/~ada/web',
    'https://git.sr.ht/%7Eada/web',
    'https://git.sr.ht/~ada/web/',
    'git@git.sr.ht:~ada/web',
    'ssh://git@git.sr.ht/~ada/web',
  ])('%s is one home-directory repo', (url) => {
    expect(ns(url)).toBe(`git.sr.ht/${ada}/web`);
  });

  it.each([
    ['https://github.com/Acme/Web.git', 'github.com/acme/web'], // harness-lint: allow
    ['git@github.com:acme/my_repo.js.git', 'github.com/acme/my_repo.js'], // harness-lint: allow
    ['https://gitlab.com/Group/Sub/app-2.git', 'gitlab.com/group/sub/app-2'], // harness-lint: allow
    ['https://example.test/o/x--y-', 'example.test/o/x--y-'],
    ['https://example.test/o/%77eb', 'example.test/o/web'],
    ['https://tfs.example.test/tfs/Default/app/_git/web', 'tfs.example.test/tfs/default/app/_git/web'],
    ['https://dev.azure.com/org/project/_git/repo/extra', 'dev.azure.com/org/project/_git/repo/extra'],
    ['git@ssh.dev.azure.com:v3/org/repo', 'ssh.dev.azure.com/v3/org/repo'],
    ['org@vs-ssh.visualstudio.com:project/_git/repo', 'vs-ssh.visualstudio.com/project/_git/repo'],
    ['https://dev.azure.com.example.test/org/project/_git/repo', 'dev.azure.com.example.test/org/project/_git/repo'],
  ])('%s keeps its own segments as %s', (url, expected) => {
    expect(ns(url)).toBe(expected);
  });
});

describe('repoNamespace: segments outside the store rule', () => {
  const seg = (raw: string) => ns(`https://example.test/${raw}/web`).split('/')[1];

  it.each([
    ['My%20Project', hashed('my-project', 'My Project')],
    ['a+b', hashed('a-b', 'a+b')],
    ['a%2Fb', hashed('a-b', 'a/b')],
    ['caf%C3%A9', hashed('cafe', 'café')],
    ['café', hashed('cafe', 'café')],
    ['%E6%97%A5%E6%9C%AC', hashed('repo', '日本')],
    ['日本', hashed('repo', '日本')],
    ['%20', hashed('repo', ' ')],
    ['.', hashed('repo', '.')],
    ['..', hashed('repo', '..')],
    ['%2e%2e', hashed('repo', '..')],
    ['.github', hashed('github', '.github')], // harness-lint: allow
    ['a%00b', hashed('a-b', 'a\0b')],
    ['a%5Cb', hashed('a-b', 'a\\b')],
    ['%2520', hashed('20', '%20')],
    ['@ada', hashed('ada', '@ada')],
  ])('%s becomes %s', (raw, expected) => {
    expect(seg(raw)).toBe(expected);
  });

  // R71: each valid %XX decodes on its own; a `%` still there after that can't be told apart from a hidden escape.
  it.each(['100%25', '100%', 'bad%zz', '50%off', '%2525zz'])('%s falls back: a percent sign is left after decoding', (raw) => {
    expect(ns(`https://example.test/${raw}/web`)).toBe(FALLBACK);
  });

  it('a Latin-1 escape is not UTF-8, so the remote has no namespace (R72)', () => {
    expect(ns('https://example.test/%E9t%E9/web')).toBe(FALLBACK);
  });

  it('gives equal names one segment', () => {
    expect(seg('My%20Project')).toBe(seg('My Project'));
    expect(seg('caf%C3%A9')).toBe(seg('café'));
  });

  it('never merges names that only share a slug', () => {
    const names = ['My Project', 'My-Project', 'my+project', 'My_Project', 'My%2FProject', '~my-project', '.my-project', '日本', 'Проект', '+++', '%20', '..', '.'];
    expect(new Set(names.map(seg)).size).toBe(names.length);
    expect(seg('~ada')).not.toBe(seg('ada'));
  });

  it('hashes the lowercased value', () => {
    expect(seg('MY%20PROJECT')).toBe(seg('my%20project'));
  });

  it('a decoded slash adds no path level', () => {
    expect(ns('https://example.test/a%2Fb/web').split('/')).toHaveLength(3);
    expect(ns('https://example.test/only%2Fone')).toBe(FALLBACK);
  });

  it('makes the host store-safe, without merging it with another', () => {
    expect(ns('git@.internal:o/r')).toBe(`${hashed('internal', '.internal')}/o/r`);
    expect(ns('https://../o/r')).toBe(`${hashed('repo', '..')}/o/r`);
  });
});

describe('repoNamespace: credentials and queries', () => {
  it.each([
    'https://user:s3cr3t@example.test/o/r.git',
    'https://s3cr3t@example.test/o/r.git',
    'https://user:s3cr3t@example.test:8443/o/r.git',
    'https://user:p@s3cr3t@example.test/o/r.git',
    'https://ada@corp.test:s3cr3t@example.test/o/r.git',
    'https://user:s3#cr3t@example.test/o/r.git',
    's3cr3t@example.test:o/r.git',
    'https://example.test/o/r.git#token=s3cr3t',
  ])('%s names only the repo', (url) => {
    expect(ns(url)).toBe('example.test/o/r');
  });

  it.each([
    'user:s3cr3t@example.test:o/r.git',
    'user:s3cr3t@example.test/o/r.git',
    'user:s3/cr3t@example.test:o/r.git',
    'ada@corp.test:s3cr3t@example.test/o/r.git',
    'https:/user:s3cr3t@example.test/o/r.git',
    'helper::https://user:s3cr3t@example.test/o/r.git',
    'https://mirror.test/https://user:s3cr3t@example.test/o/r.git',
    'https://user:1234/s3cr3t@example.test/o/r.git',
  ])('%s falls back when a credential sits where the path should be', (url) => {
    expect(ns(url)).toBe(FALLBACK);
  });

  // A query may be what names the repo, so dropping it would merge repos; and it may hold a token (R58).
  it.each([
    'https://example.test/o/r?token=s3cr3t',
    'https://example.test/cgi-bin/serve?repo=web.git',
    'git@example.test:o/what?',
    'https://example.test/o/r.git?token=s3cr3t',
    'https://example.test/o/r.git/?token=s3cr3t',
    'https://example.test/o/r.git?next=https://user:s3cr3t@mirror.test/x',
    'git@example.test:o/r.git?token=s3cr3t',
    'https://example.test/serve.git?repo=a',
  ])('%s falls back on any query', (url) => {
    expect(ns(url)).toBe(FALLBACK);
  });

  it('keeps a # that is part of an ssh path', () => {
    expect(ns('git@example.test:srv/c#-app')).toBe(`example.test/srv/${hashed('c-app', 'c#-app')}`);
  });

  it('keeps an @ that cannot end a credential', () => {
    expect(ns('https://example.test/@ada/web')).toBe(`example.test/${hashed('ada', '@ada')}/web`);
    expect(ns('git@example.test:o/app@2')).toBe(`example.test/o/${hashed('app-2', 'app@2')}`);
  });
});

describe('repoNamespace: hostile remotes', () => {
  const SEGMENT = /^(?:(?!\.)[A-Za-z0-9._-]+|~[0-9a-f]{8})$/; // an ssh home is `~<hash>` (R72)
  const pieces = [
    'a', '.', '..', '...', '.hidden', '-flag', '%', '%zz', '%00', '%0A', '%2F', '%2e%2e', '%5C', '%FF', '%E2%80%A8', ' ', '\t', '\n', '\r',
    '\\', '~', '+', '@', ':', '::', '#', '?', '*', '$(id)', '`id`', '"', "'", '日本', '‮', '\ud800', '́', '//', 'x.git', '_git', 'v3', '😀',
  ];
  const shapes: Array<(x: string) => string> = [
    (x) => x,
    (x) => `https://example.test/${x}/web`,
    (x) => `https://example.test/o/${x}`,
    (x) => `https://${x}/o/web`,
    (x) => `https://${x}@example.test/o/web`,
    (x) => `ssh://git@example.test:22/${x}/${x}`,
    (x) => `file:///srv/${x}/web`,
    (x) => `git@example.test:${x}/web`,
    (x) => `${x}:o/web`,
    (x) => `helper::${x}/web`,
    (x) => `https://dev.azure.com/org/${x}/_git/repo`,
    (x) => `https://dev.azure.com/${x}/_git/${x}`,
    (x) => `git@ssh.dev.azure.com:v3/org/${x}/${x}`,
    (x) => `https://${x}.visualstudio.com/project/_git/repo`,
  ];
  const remotes = pieces.flatMap((a) => ['', 'z', ...pieces].flatMap((b) => shapes.map((shape) => shape(a + b))));

  it('yields only store-safe segments, or the local fallback', () => {
    const bad = remotes.filter((url) => {
      const got = ns(url);
      return got !== FALLBACK && !got.split('/').every((s) => SEGMENT.test(s));
    });
    expect(bad.slice(0, 10)).toEqual([]);
  });
});

describe('canonicalNamespace over every remote above (R55)', () => {
  it('leaves each derived namespace as it is', () => {
    expect(derived.size).toBeGreaterThan(1000);
    const moved = [...derived].map((url) => [url, ns(url)]).filter(([, got]) => canonicalNamespace(got!) !== got);
    expect(moved.slice(0, 10)).toEqual([]);
  });
});
