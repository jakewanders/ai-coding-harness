import { describe, expect, it } from 'vitest';
import { branchNameFor, slugify, startUnitId, syntheticId, unitFromBranch } from '../../src/store/ids.js';

describe('syntheticId', () => {
  it('is local- plus 8 hex, stable for equal text, different for different text', () => {
    const a = syntheticId('fix the login redirect');
    expect(a).toMatch(/^local-[0-9a-f]{8}$/);
    expect(syntheticId('fix the login redirect')).toBe(a);
    expect(syntheticId('fix the logout redirect')).not.toBe(a);
    expect(syntheticId('')).toMatch(/^local-[0-9a-f]{8}$/);
  });
});

describe('startUnitId for a pr', () => {
  it.each([
    ['https://example.test/o/n/pull/7#issuecomment-987654', 'pr-7'],
    ['https://example.test/o/n/pull/7/files', 'pr-7'],
    ['https://example.test/o/p/_git/n/pullrequest/7?discussionId=55', 'pr-7'],
    ['https://example.test/o/n/-/merge_requests/7#note_987654', 'pr-7'],
    ['https://example.test/o/n/pull/7 ', 'pr-7'],
    [' #7 ', 'pr-7'],
    ['PR #7', 'pr-7'],
    ['!7', 'pr-7'],
    ['group/project!7', 'pr-7'],
    ['group/sub/project!7', 'pr-7'],
    ['MR !7', 'pr-7'],
    ['mr 7', 'pr-7'],
    ['PR !7', 'pr-7'],
    ['pull/7', 'pr-7'],
    ['merge_requests/7', 'pr-7'],
    ['group/sub/project#7', 'pr-7'],
    ['https://git.example.test/~ada/web/patches/12', 'pr-12'],
    ['https://review.example.test/c/web/+/123', 'pr-123'],
    ['https://review.example.test/c/web/+/123/2', 'pr-123'],
  ])('%j gives %s', (ref, id) => {
    expect(startUnitId({ source: 'pr', ref })).toBe(id);
    expect(startUnitId({ source: 'pr', ref, text: 'the change' })).toBe(id);
  });

  it.each([
    'https://example.test/o/n/issues/3?next=/pull/9',
    'https://example.test/o/n/tree/v2#L120',
    'feature/retry-2',
    'https://gitlab.example.test/o/n/-/issues/3',
  ])('%j has no number in its path, so it gets a synthetic id from the ref', (ref) => {
    expect(startUnitId({ source: 'pr', ref })).toBe(syntheticId(ref));
    expect(startUnitId({ source: 'pr', ref, text: 'the change' })).toBe(syntheticId(ref));
  });

  it('takes the synthetic id from the text only when there is no ref', () => {
    expect(startUnitId({ source: 'pr', text: 'the change' })).toBe(syntheticId('the change'));
    expect(startUnitId({ source: 'pr', ref: '  ', text: 'the change' })).toBe(syntheticId('the change'));
  });

  it('never gives two different refs with the same text one id', () => {
    const a = startUnitId({ source: 'pr', ref: 'feature/a', text: 'Bump dependencies' });
    const b = startUnitId({ source: 'pr', ref: 'feature/b', text: 'Bump dependencies' });
    expect(a).not.toBe(b);
    expect(startUnitId({ source: 'pr', ref: '!7', text: 'Bump dependencies' })).not.toBe(startUnitId({ source: 'pr', ref: '!8', text: 'Bump dependencies' }));
  });
});

describe('unitFromBranch', () => {
  it('extracts the first tracker-form token', () => {
    expect(unitFromBranch('feat/ABC-12-login')).toBe('ABC-12');
    expect(unitFromBranch('ABC-12')).toBe('ABC-12');
    expect(unitFromBranch('jake/XY9-7_thing')).toBe('XY9-7');
    expect(unitFromBranch('fix/ABC-12-then-DEF-3')).toBe('ABC-12');
  });

  it('falls back to an exact known id and otherwise returns null', () => {
    expect(unitFromBranch('local-1a2b3c4d', ['local-1a2b3c4d'])).toBe('local-1a2b3c4d');
    expect(unitFromBranch('feature/local-1a2b3c4d-thing', ['local-1a2b3c4d'])).toBe('local-1a2b3c4d');
    expect(unitFromBranch('main', ['local-1a2b3c4d'])).toBeNull();
    expect(unitFromBranch('feature/abc-12-lower')).toBeNull();
    expect(unitFromBranch('')).toBeNull();
  });
});

describe('slugify', () => {
  it('lowercases, strips punctuation, collapses separators', () => {
    expect(slugify('Fix the Login  Redirect!')).toBe('fix-the-login-redirect');
    expect(slugify('  --Leading & trailing--  ')).toBe('leading-trailing');
    expect(slugify('Ünïcödé façade')).toBe('unicode-facade');
    expect(slugify('')).toBe('');
    expect(slugify('!!!')).toBe('');
  });
});

describe('branchNameFor', () => {
  it('joins id and slug, trims to 60 chars without a trailing dash', () => {
    expect(branchNameFor('ABC-12', 'Fix the login redirect')).toBe('ABC-12-fix-the-login-redirect');
    const long = branchNameFor('ABC-12', 'a'.repeat(30) + ' ' + 'b'.repeat(40));
    expect(long.length).toBeLessThanOrEqual(60);
    expect(long.startsWith('ABC-12-')).toBe(true);
    expect(long.endsWith('-')).toBe(false);
    expect(branchNameFor('ABC-12', '')).toBe('ABC-12');
    expect(branchNameFor('ABC-12', '???')).toBe('ABC-12');
  });
});
