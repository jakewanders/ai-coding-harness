import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { isSafeNamespace } from '../../src/store/local.js';
import { canonicalNamespace, repoNamespace } from '../../src/store/paths.js';

const home = (user: string): string => `~${createHash('sha256').update(user.toLowerCase(), 'utf8').digest('hex').slice(0, 8)}`;

describe('the ssh home user is hashed, never slugged (closing review m5)', () => {
  it.each([
    ['alice@host.test:~/repos/web', 'alice', 'repos/web'],
    ['ssh://alice@host.test/~/repos/web', 'alice', 'repos/web'],
    ['ssh://Alice@host.test:2222/~/web', 'Alice', 'web'],
    ['ssh://fakesecret9@host.test/~/r', 'fakesecret9', 'r'],
    ['ssh://a@b.test@host.test/~/web', 'a@b.test', 'web'],
  ])('%s', (url, user, rest) => {
    const ns = repoNamespace(url, 'dir');
    expect(ns).toBe(`host.test/${home(user)}/${rest}`);
    expect(ns).not.toMatch(/fakesecret9|alice|b-test/i);
    expect(isSafeNamespace(ns)).toBe(true);
    expect(canonicalNamespace(ns)).toBe(ns);
  });

  it('one user in any case is one home, two users are two', () => {
    expect(repoNamespace('Bob@host.test:~/web', 'dir')).toBe(repoNamespace('bob@host.test:~/web', 'dir'));
    expect(repoNamespace('bob@host.test:~/web', 'dir')).not.toBe(repoNamespace('alice@host.test:~/web', 'dir'));
  });

  it('a literal tilde path that is not a home keeps its slug form', () => {
    expect(repoNamespace('https://git.sr.ht/~ada/web', 'dir')).not.toContain('~');
  });

  it.each(['a/~', 'a/~abc', 'a/~0123456789', 'a/~ghijklmn', 'a/b~01234567'])('the store refuses %j', (ns) => {
    expect(isSafeNamespace(ns)).toBe(false);
  });
});

describe('an escape that decodes to invalid UTF-8 falls back to local (P2a minor)', () => {
  it.each([
    'https://host.test/o/r%C0%BFtoken=fakesecret9',
    'https://host.test/o/r%E0%80%BFtoken=fakesecret9',
    'https://host.test/o/r%F0%80%80%BFtoken=fakesecret9',
    'git@host.test:o/r%C0%BFtoken=fakesecret9',
    'ssh://git@host.test/o/r%FFx',
    'https://host.test/o/r%253C0%25BFx',
  ])('%s', (url) => {
    expect(repoNamespace(url, 'dir')).toBe('local/dir');
  });

  it('valid encoded names still name the repo', () => {
    expect(repoNamespace('https://host.test/o/caf%C3%A9', 'dir')).not.toBe('local/dir');
    expect(repoNamespace('https://host.test/o/%E6%97%A5%E6%9C%AC', 'dir')).not.toBe('local/dir');
    expect(repoNamespace('https://host.test/My%20Project/web', 'dir')).not.toBe('local/dir');
  });
});
