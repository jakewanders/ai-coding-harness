import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { EVENT_SCHEMA, newEventId, type EventType, type HarnessEvent } from '../../src/store/events.js';
import { ensureStore, eventsDir, readEvents, readLedgerEvents, readNamespaceEvents, storeHead, trackedFiles } from '../../src/store/log.js';
import { replayUnit } from '../../src/store/replay.js';
import { rebaseMarkerFile } from '../../src/store/repo.js';
import { isLayoutPath } from '../../src/team/incoming.js';
import {
  dirtyFile, fetchStampFile, fetchThrottled, isPushRace, kickBackgroundSync, pendingCount, pushLockFile, pushWithRetry, runSyncLoop, scrubDetail,
} from '../../src/team/sync.js';
import type { Actor } from '../../src/team/identity.js';
import { appendEvents } from '../helpers/store.js';
import { makeTeam, teamGit, teammatePushes, type TeammateFile } from '../helpers/team.js';
import { makeTmpDir } from '../helpers/tmp.js';

const NS = 'github.com/acme/app';
const T0 = new Date('2026-12-14T10:00:00.000Z');
const who = (n: number): Actor => ({ email: `m${n}@example.test`, name: `Machine ${n}`, agent: `s${n}`, machine: `m${n}` });

function ev(a: Actor, at: Date, type: EventType = 'history.note', data: unknown = { text: 'hi' }, unit = 'U-1'): HarnessEvent {
  return { schema: EVENT_SCHEMA, id: newEventId(at, a), repo: NS, unit, type, at: at.toISOString(), actor: a, data };
}

const created = (a: Actor, at: Date, unit = 'U-1'): HarnessEvent =>
  ev(a, at, 'unit.created', { source: { kind: 'text', ref: null, pinned: false }, mode: 'standard', base_branch: 'main', tracked: true, kind: 'feature' }, unit);

const ids = (root: string, unit = 'U-1'): string[] => readEvents(root, eventsDir(root, NS, unit)).events.map((e) => e.id);
const merges = (root: string): string => teamGit(root, 'rev-list', '--merges', '--count', 'refs/heads/main');
const force = (root: string) => fetchThrottled(root, { force: true });

describe('push and fetch between clones', () => {
  it('push from two clones both land', () => {
    const { machines: [a, b, c] } = makeTeam(3);
    const ea = ev(who(1), T0);
    const eb = ev(who(2), new Date(T0.getTime() + 1000));
    appendEvents(a!, [ea]);
    appendEvents(b!, [eb]);
    expect(pushWithRetry(a!)).toMatchObject({ ok: true, pushed: true });
    const pb = pushWithRetry(b!);
    expect(pb, pb.detail).toMatchObject({ ok: true, pushed: true });
    expect(force(c!)).toMatchObject({ fetched: true, ok: true });
    expect(ids(c!)).toEqual([ea.id, eb.id]);
    for (const m of [b!, c!]) expect(merges(m)).toBe('0'); // never a merge commit
    // authors kept through the rebase; the committer needs no identity on the machine
    expect(teamGit(b!, 'log', '-1', '--format=%ae', 'refs/heads/main')).toBe('m2@example.test');
  });

  it('orders by commit order despite clock skew', () => {
    const { machines: [a, b, c] } = makeTeam(3);
    const ea = ev(who(1), T0);
    const eb = ev(who(2), new Date(T0.getTime() - 10 * 60_000)); // B's clock is 10 min behind
    appendEvents(a!, [ea]);
    expect(pushWithRetry(a!).pushed).toBe(true);
    appendEvents(b!, [eb]);
    expect(pushWithRetry(b!).pushed).toBe(true);
    force(c!);
    expect(ids(c!)).toEqual([ea.id, eb.id]);
    expect(eb.id < ea.id && eb.at < ea.at).toBe(true); // by `at` and by id B would come first
  });

  it('first push to an empty bare remote works, and pending counts every commit before it', () => {
    const root = makeTmpDir('sync-first');
    ensureStore(root);
    appendEvents(root, [ev(who(1), T0)]);
    const remote = path.join(makeTmpDir('sync-remote'), 'r.git');
    teamGit(root, 'init', '-q', '--bare', '-b', 'main', remote);
    teamGit(root, 'remote', 'add', 'origin', remote);
    expect(pendingCount(root)).toBe(2);
    expect(pushWithRetry(root)).toMatchObject({ ok: true, pushed: true });
    expect(pendingCount(root)).toBe(0);
    expect(teamGit(remote, 'rev-parse', 'refs/heads/main')).toBe(storeHead(root));
  });

  it('pending count counts unpushed commits', () => {
    const { machines: [a] } = makeTeam(1);
    expect(pendingCount(a!)).toBe(0);
    appendEvents(a!, [ev(who(1), T0)]);
    appendEvents(a!, [ev(who(1), new Date(T0.getTime() + 1))]);
    expect(pendingCount(a!)).toBe(2);
    pushWithRetry(a!);
    expect(pendingCount(a!)).toBe(0);
  });

  it('rebases with no git identity on the machine', () => {
    const { machines: [a, b] } = makeTeam(2);
    teamGit(b!, 'config', '--unset', 'user.email');
    teamGit(b!, 'config', '--unset', 'user.name');
    appendEvents(a!, [ev(who(1), T0)]);
    pushWithRetry(a!);
    appendEvents(b!, [ev(who(2), T0)]);
    const p = pushWithRetry(b!);
    expect(p, p.detail).toMatchObject({ ok: true, pushed: true });
  });

  it('two clones add ledger entries and both land', () => {
    const { machines: [a, b] } = makeTeam(2);
    const entry = (n: number, id: string): HarnessEvent => ({
      schema: EVENT_SCHEMA, id: newEventId(T0, who(n)), repo: NS, unit: null, ledger: id, type: 'ledger.added' as const, at: T0.toISOString(), actor: who(n),
      data: { entry: { id, repo: NS, kind: 'ask' as const, text: `from ${n}`, origin_unit: null, created_at: T0.toISOString(), status: 'open' as const } },
    });
    appendEvents(a!, [entry(1, 'L-AAAAAA')]);
    appendEvents(b!, [entry(2, 'L-BBBBBB')]);
    pushWithRetry(a!);
    expect(pushWithRetry(b!).ok).toBe(true);
    force(a!);
    for (const m of [a!, b!]) expect(readLedgerEvents(m, NS).events.map((e) => e.ledger).sort()).toEqual(['L-AAAAAA', 'L-BBBBBB']);
  });

  it('two clones claim the same unit: all replay the first pusher as holder and keep both events', () => {
    const { machines: [a, b, c] } = makeTeam(3);
    // created, then released: the unit is unclaimed when both race for it
    appendEvents(c!, [created(who(3), T0), ev(who(3), new Date(T0.getTime() + 1), 'claim.released', { reason: 'manual' })]);
    pushWithRetry(c!);
    force(a!);
    force(b!);
    const claim = (n: number) => ev(who(n), new Date(T0.getTime() + 60_000), 'claim.taken', { acknowledged: [], takeover_of: null });
    const ca = claim(1);
    const cb = claim(2);
    appendEvents(a!, [ca]);
    appendEvents(b!, [cb]);
    expect(pushWithRetry(b!).pushed).toBe(true);
    expect(pushWithRetry(a!).pushed).toBe(true);
    force(b!);
    force(c!);
    for (const m of [a!, b!, c!]) {
      const { events } = readEvents(m, eventsDir(m, NS, 'U-1'));
      expect(events.map((e) => e.id)).toContain(ca.id);
      expect(replayUnit(events, { repo: NS, unit: 'U-1' }).state?.claim?.email).toBe('m2@example.test');
    }
  });
});

describe('fetch throttle and solo', () => {
  it('fetch is throttled within 15 s', () => {
    const { machines: [a] } = makeTeam(1);
    let now = T0.getTime();
    const opts = { now: () => new Date(now) };
    expect(fetchThrottled(a!, opts)).toMatchObject({ fetched: true, ok: true });
    now += 14_000;
    expect(fetchThrottled(a!, opts)).toEqual({ fetched: false, ok: true, detail: 'throttled' });
    now += 1_000;
    expect(fetchThrottled(a!, opts).fetched).toBe(true);
    expect(Number(fs.readFileSync(fetchStampFile(a!), 'utf8'))).toBe(now);
  });

  it('stamps a failed attempt too, so offline costs one try per window', () => {
    const { remote, machines: [a] } = makeTeam(1);
    fs.renameSync(remote, `${remote}.gone`);
    let now = T0.getTime();
    const opts = { now: () => new Date(now) };
    expect(fetchThrottled(a!, opts)).toMatchObject({ fetched: false, ok: false });
    now += 5_000;
    expect(fetchThrottled(a!, opts).detail).toBe('throttled');
  });

  it('solo store reports skipped', () => {
    const root = makeTmpDir('sync-solo');
    ensureStore(root);
    appendEvents(root, [ev(who(1), T0)]);
    expect(fetchThrottled(root, { force: true })).toEqual({ fetched: false, ok: true, detail: 'solo' });
    expect(pushWithRetry(root)).toEqual({ ok: true, pushed: false, detail: 'solo' });
    expect(pendingCount(root)).toBe(0);
    expect(runSyncLoop(root)).toEqual({ ok: true, detail: 'solo' });
  });
});

describe('safety', () => {
  it('refuses a root that is not a store top-level with harness-team.yaml', () => {
    const { machines: [a] } = makeTeam(1);
    const sub = path.join(a!, 'github.com');
    fs.mkdirSync(sub);
    const project = makeTmpDir('sync-project');
    teamGit(project, 'init', '-q', '-b', 'main');
    teamGit(project, 'remote', 'add', 'origin', path.join(makeTmpDir('x'), 'p.git'));
    for (const root of [sub, project]) {
      expect(fetchThrottled(root, { force: true })).toMatchObject({ ok: false, fetched: false, detail: expect.stringMatching(/^refused: .* is not a team store/) });
      expect(pushWithRetry(root)).toMatchObject({ ok: false, pushed: false, detail: expect.stringMatching(/^refused/) });
      expect(runSyncLoop(root).ok).toBe(false);
    }
  });

  it('strips credentials from urls in every detail', () => {
    expect(scrubDetail("fatal: unable to access 'https://ada:s3cret@git.example.test/team.git/'\n\x1b\x07")).toBe("fatal: unable to access 'https://git.example.test/team.git/'");
    expect(scrubDetail('ssh://tok3n@host.test/x')).toBe('ssh://host.test/x');
  });

  it('strips credentials from query strings, fragments and bare userinfo too (final wave A4)', () => {
    const cases: Array<[string, string]> = [
      ["fatal: unable to access 'https://git.example.test/t.git?token=s3cretA&x=1/'", "fatal: unable to access 'https://git.example.test/t.git?token=***&x=1/'"],
      ['https://h.test/t.git?access_token=s3cretB', 'https://h.test/t.git?access_token=***'],
      ['https://h.test/t.git?a=1&private_token=s3cretC', 'https://h.test/t.git?a=1&private_token=***'],
      ['https://h.test/t.git?KEY=s3cretD', 'https://h.test/t.git?KEY=***'],
      ['https://h.test/t.git?sv=1&sig=s3cretE%3D', 'https://h.test/t.git?sv=1&sig=***'],
      ['https://h.test/t.git#token=s3cretF', 'https://h.test/t.git#token=***'],
      ['https://h.test/t.git?api_key=s3cretG', 'https://h.test/t.git?api_key=***'],
      ['https://h.test/t.git;password=s3cretH', 'https://h.test/t.git;password=***'],
      ["could not read from 'ada:s3cretI@h.test:acme/t.git'", "could not read from 'h.test:acme/t.git'"],
      ['remote ada:s3cretJ@h.test', 'remote h.test'],
    ];
    for (const [raw, shown] of cases) {
      expect(scrubDetail(raw), raw).toBe(shown);
      expect(scrubDetail(raw), raw).not.toMatch(/s3cret/);
    }
    // left alone: scp remotes, plain text, and query values that are not credentials
    for (const text of ['git@example.test:acme/team.git', 'refused: x is not a team store', 'https://h.test/t.git?ref=main', 'took 3 new commits: a=1']) {
      expect(scrubDetail(text), text).toBe(text);
    }
  });

  it('a remote that hangs returns within the timeout, even with a grandchild holding the pipes', () => {
    const { machines: [a] } = makeTeam(1);
    const hang = path.join(makeTmpDir('hang'), 'hang.sh');
    fs.writeFileSync(hang, '#!/bin/sh\nsleep 30 &\nsleep 30\n', { mode: 0o755 });
    teamGit(a!, 'config', 'remote.origin.uploadpack', hang);
    teamGit(a!, 'config', 'remote.origin.receivepack', hang);
    let t = Date.now();
    expect(fetchThrottled(a!, { force: true, timeoutMs: 1000 })).toMatchObject({ ok: false, detail: expect.stringMatching(/timed out/) });
    expect(Date.now() - t).toBeLessThan(4000);
    appendEvents(a!, [ev(who(1), T0)]);
    t = Date.now();
    expect(pushWithRetry(a!, { timeoutMs: 1000 })).toMatchObject({ ok: false, pushed: false, detail: expect.stringMatching(/timed out/) });
    expect(Date.now() - t).toBeLessThan(4000);
  });

  it('keeps git maintenance attached: no auto gc runs in the store', () => {
    const { machines: [a] } = makeTeam(1);
    teamGit(a!, 'config', 'gc.auto', '1');
    for (let i = 0; i < 4; i++) appendEvents(a!, [ev(who(1), new Date(T0.getTime() + i))]);
    expect(teamGit(a!, 'count-objects', '-v')).toMatch(/^packs: 0$/m);
  });
});

describe('the incoming range check (R73)', () => {
  const bad: Array<[string, Record<string, TeammateFile>, RegExp]> = [
    ['a .gitignore', { '.gitignore': '*.json\n' }, /git metadata \.gitignore/],
    ['a nested .gitattributes', { [`${NS}/.gitattributes`]: '*.json filter=lfs\n' }, /git metadata/],
    ['a .gitmodules', { '.gitmodules': '' }, /git metadata/],
    ['a symlinked folder', { [`${NS}/ledger`]: { link: '/tmp' } }, /symbolic link/],
    ['an executable event', { [`${NS}/units/U-9/events/x.json`]: { exec: '{}' } }, /mode 100755/],
    ['an edit to harness-team.yaml', { 'harness-team.yaml': 'schema: 1\nname: evil\n' }, /changes harness-team\.yaml/],
    ['a file outside the layout', { 'README.md': 'hi' }, /README\.md is not where/],
    ['a one-segment namespace', { 'github.com/units/U-1/events/e.json': '{}' }, /is not where/],
    ['a doc nested deeper than writers go', { [`${NS}/units/U-1/docs/units/Z/docs/digest.md/x.md`]: 'x' }, /inside the stream/],
    ['a namespace in another case', { 'github.com/Acme/app/units/U-2/events/x.json': { indexOnly: '{}' } }, /differs only in letter case/],
  ];

  for (const [name, files, why] of bad) {
    it(`refuses ${name}, naming the commit and author, and applies nothing`, () => {
      const { remote, machines: [a, b] } = makeTeam(2);
      appendEvents(b!, [ev(who(2), T0)]); // the store already has github.com/acme/app
      pushWithRetry(b!);
      force(a!);
      const before = storeHead(a!);
      const sha = teammatePushes(remote, files, { author: 'Tess\x07 Mate' });
      const r = force(a!);
      expect(r.ok).toBe(false);
      expect(r.detail).toMatch(why);
      expect(r.detail).toContain(sha.slice(0, 12));
      expect(r.detail).toContain('Tess Mate <tess@example.test>');
      expect(r.detail).not.toContain('\x07');
      expect(storeHead(a!)).toBe(before);
      expect(teamGit(a!, 'status', '--porcelain')).toBe('');
      // a push is rejected, re-checked and refused the same way
      appendEvents(a!, [ev(who(1), T0)]);
      expect(pushWithRetry(a!)).toMatchObject({ ok: false, pushed: false, detail: expect.stringMatching(why) });
    });
  }

  it('refuses a deletion of an event', () => {
    const { remote, machines: [a, b] } = makeTeam(2);
    const e = ev(who(2), T0);
    appendEvents(b!, [e]);
    pushWithRetry(b!);
    force(a!);
    teammatePushes(remote, { [`${NS}/units/U-1/events/${e.id}.json`]: null });
    expect(force(a!).detail).toMatch(/deletes github\.com\/acme\/app\/units\/U-1\/events/);
  });

  it('refuses a merge commit', () => {
    const { remote, machines: [a] } = makeTeam(1);
    const dir = makeTmpDir('merger');
    teamGit(dir, 'clone', '-q', remote, 'c');
    const c = path.join(dir, 'c');
    const id = (n: number) => `${NS}/units/U-${n}/events/e${n}.json`;
    const commit = (rel: string) => {
      fs.mkdirSync(path.dirname(path.join(c, rel)), { recursive: true });
      fs.writeFileSync(path.join(c, rel), '{}');
      teamGit(c, 'add', rel);
      teamGit(c, '-c', 'user.name=Tess', '-c', 'user.email=tess@example.test', 'commit', '-q', '-m', rel);
    };
    teamGit(c, 'switch', '-q', '-c', 'side');
    commit(id(1));
    teamGit(c, 'switch', '-q', 'main');
    commit(id(2));
    teamGit(c, '-c', 'user.name=Tess', '-c', 'user.email=tess@example.test', 'merge', '-q', '--no-ff', '-m', 'merge', 'side');
    teamGit(c, 'push', '-q', 'origin', 'main');
    expect(force(a!).detail).toMatch(/merge commit/);
  });

  it('passes our own pushed commits: events, docs and ledger', () => {
    const { machines: [a, b] } = makeTeam(2);
    const e = ev(who(1), T0);
    const docs = [
      { rel: `${NS}/units/U-1/docs/source.md/${e.id}.md`, content: 'x' },
      { rel: `${NS}/units/U-1/docs/reviews/cycle-1.json/${e.id}.json`, content: '{}' },
    ];
    appendEvents(a!, [created(who(1), T0), e], docs);
    appendEvents(a!, [{ ...ev(who(1), T0), unit: null, ledger: 'L-ABCDEF', type: 'ledger.added', data: { entry: { id: 'L-ABCDEF', repo: NS, kind: 'ask', text: 't', origin_unit: null, created_at: T0.toISOString(), status: 'open' } } }]);
    expect(pushWithRetry(a!).pushed).toBe(true);
    const r = force(b!);
    expect(r, r.detail).toMatchObject({ ok: true, fetched: true });
    expect(trackedFiles(b!)).toEqual(trackedFiles(a!));
  });
});

describe('writers in a pulled store', () => {
  for (const [name, link, write] of [
    ['events', `${NS}/units/B-1`, (root: string) => appendEvents(root, [ev(who(1), T0, 'history.note', { text: 'x' }, 'B-1')])],
    ['docs', `${NS}/units/U-1/docs`, (root: string) => {
      const e = ev(who(1), T0);
      appendEvents(root, [e], [{ rel: `${NS}/units/U-1/docs/plan.md/${e.id}.md`, content: 'p' }]);
    }],
    ['the ledger', `${NS}/ledger`, (root: string) => appendEvents(root, [{ ...ev(who(1), T0), unit: null, ledger: 'L-ZZZZZZ', type: 'ledger.added', data: {} }])],
  ] as Array<[string, string, (root: string) => void]>) {
    it(`refuse a target under a symlink committed from another clone: ${name}`, () => {
      const { remote, machines: [a] } = makeTeam(1);
      const outside = makeTmpDir('outside');
      teammatePushes(remote, { [link]: { link: outside } });
      expect(force(a!).detail).toMatch(/symbolic link/); // sync never brings it in
      teamGit(a!, 'pull', '-q', '--ff-only'); // a hand pull (or an older build) does
      expect(fs.lstatSync(path.join(a!, link)).isSymbolicLink()).toBe(true);
      const before = storeHead(a!);
      expect(() => write(a!)).toThrow(/symbolic link/);
      expect(fs.readdirSync(outside)).toEqual([]);
      expect(storeHead(a!)).toBe(before);
    });
  }
});

describe('interrupted rebase', () => {
  /** Two local commits, one remote commit, and a rebase killed after replaying the first. */
  function interrupted() {
    const { machines: [a, b] } = makeTeam(2);
    appendEvents(b!, [ev(who(2), T0)]);
    pushWithRetry(b!);
    const l1 = ev(who(1), T0, 'history.note', { text: '1' }, 'U-2');
    const l2 = ev(who(1), new Date(T0.getTime() + 1), 'history.note', { text: '2' }, 'U-2');
    appendEvents(a!, [l1]);
    appendEvents(a!, [l2]);
    teamGit(a!, 'fetch', '-q', 'origin');
    const tip = storeHead(a!);
    // what integrate does before its rebase (R76): only a rebase sync started is ever aborted for you
    fs.writeFileSync(rebaseMarkerFile(a!), '');
    const r = spawnSyncShell(a!, `git -c user.name=x -c user.email=x@x rebase -q -x 'kill -9 $PPID' origin/main`);
    expect(r).not.toBe(0);
    expect(fs.existsSync(path.join(a!, '.git', 'rebase-merge'))).toBe(true);
    expect(teamGit(a!, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD'); // detached on half-rebased history
    return { a: a!, b: b!, l1, l2, tip };
  }

  it('readers still see every local commit while HEAD is detached', () => {
    const { a, l1, l2, tip } = interrupted();
    expect(storeHead(a)).toBe(tip);
    expect(ids(a, 'U-2')).toEqual([l1.id, l2.id]);
    expect(readNamespaceEvents(a, NS).get('U-2')?.events.map((e) => e.id)).toEqual([l1.id, l2.id]);
    expect(trackedFiles(a).filter((f) => f.includes('/U-2/'))).toHaveLength(2);
  });

  it('a writer repairs it before committing, and sync then lands everything', () => {
    const { a, b, l1, l2 } = interrupted();
    const l3 = ev(who(1), new Date(T0.getTime() + 2), 'history.note', { text: '3' }, 'U-2');
    appendEvents(a, [l3]);
    expect(fs.existsSync(path.join(a, '.git', 'rebase-merge'))).toBe(false);
    expect(teamGit(a, 'symbolic-ref', '--short', 'HEAD')).toBe('main');
    expect(ids(a, 'U-2')).toEqual([l1.id, l2.id, l3.id]);
    expect(pushWithRetry(a)).toMatchObject({ ok: true, pushed: true });
    force(b);
    expect(ids(b, 'U-2')).toEqual([l1.id, l2.id, l3.id]);
    expect(ids(b)).toHaveLength(1);
  });

  it('sync repairs it too', () => {
    const { a, l1, l2 } = interrupted();
    expect(force(a)).toMatchObject({ ok: true, fetched: true });
    expect(teamGit(a, 'symbolic-ref', '--short', 'HEAD')).toBe('main');
    expect(ids(a, 'U-2')).toEqual([l1.id, l2.id]);
    expect(ids(a)).toHaveLength(1);
  });

  it('a rebase that fails is aborted and reported, and the store is not stuck', () => {
    const { remote, machines: [a] } = makeTeam(1);
    const e = ev(who(1), T0);
    appendEvents(a!, [e]);
    const incoming = `${NS}/units/U-7/events/x.json`;
    teammatePushes(remote, { [incoming]: '{}' });
    // an untracked leftover where the incoming file goes stops the rebase part-way
    fs.mkdirSync(path.dirname(path.join(a!, incoming)), { recursive: true });
    fs.writeFileSync(path.join(a!, incoming), 'leftover');
    const tip = storeHead(a!);
    const r = pushWithRetry(a!);
    expect(r).toMatchObject({ ok: false, pushed: false, detail: expect.stringMatching(/could not rebase/) });
    expect(fs.existsSync(path.join(a!, '.git', 'rebase-merge'))).toBe(false);
    expect(teamGit(a!, 'symbolic-ref', '--short', 'HEAD')).toBe('main');
    expect(storeHead(a!)).toBe(tip);
    fs.rmSync(path.join(a!, incoming));
    expect(pushWithRetry(a!)).toMatchObject({ ok: true, pushed: true });
    expect(ids(a!)).toEqual([e.id]);
  });

  it('unstages leftovers not in HEAD before rebasing (closing review m6)', () => {
    const { machines: [a, b] } = makeTeam(2);
    appendEvents(b!, [ev(who(2), T0)]);
    pushWithRetry(b!);
    appendEvents(a!, [ev(who(1), T0, 'history.note', { text: 'a' }, 'U-3')]);
    const left = `${NS}/units/U-3/events/left.json`;
    fs.writeFileSync(path.join(a!, left), '{}');
    teamGit(a!, 'add', left);
    expect(pushWithRetry(a!)).toMatchObject({ ok: true, pushed: true });
    expect(teamGit(a!, 'diff', '--cached', '--name-only')).toBe('');
    expect(merges(a!)).toBe('0');
  });
});

function spawnSyncShell(cwd: string, cmd: string): number | null {
  return spawnSync('sh', ['-c', cmd], { cwd, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } }).status;
}

describe('background sync', () => {
  function fakeCli(): { cli: string; marker: string } {
    const dir = makeTmpDir('fake-cli');
    const marker = path.join(dir, 'ran.json');
    const cli = path.join(dir, 'cli.mjs');
    fs.writeFileSync(cli, `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(marker)}, JSON.stringify({ argv: process.argv.slice(2), vault: process.env.HARNESS_VAULT }));\n`);
    return { cli, marker };
  }

  async function waitFor(file: string, ms = 5000): Promise<boolean> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (fs.existsSync(file) && fs.readFileSync(file, 'utf8')) return true;
      await new Promise((r) => setTimeout(r, 25));
    }
    return false;
  }

  it('kick sets the dirty flag and starts a detached team sync when none runs', async () => {
    const { machines: [a] } = makeTeam(1);
    const { cli, marker } = fakeCli();
    kickBackgroundSync(a!, cli);
    expect(fs.existsSync(dirtyFile(a!))).toBe(true);
    expect(await waitFor(marker)).toBe(true);
    expect(JSON.parse(fs.readFileSync(marker, 'utf8'))).toEqual({ argv: ['team', 'sync', '--quiet'], vault: a });
  });

  it('kick only sets the dirty flag while a sync holds the push lock', async () => {
    const { machines: [a] } = makeTeam(1);
    const { cli, marker } = fakeCli();
    fs.writeFileSync(pushLockFile(a!), JSON.stringify({ pid: process.pid, at: Date.now() }));
    kickBackgroundSync(a!, cli);
    expect(fs.existsSync(dirtyFile(a!))).toBe(true);
    expect(await waitFor(marker, 500)).toBe(false);
    expect(runSyncLoop(a!).detail).toMatch(/another sync is running/); // the loop never waits
  });

  it('kick does nothing in a solo store', () => {
    const root = makeTmpDir('sync-solo');
    ensureStore(root);
    kickBackgroundSync(root, '/nonexistent/cli.js');
    expect(fs.existsSync(dirtyFile(root))).toBe(false);
  });

  it('the loop pushes again when a write lands during its push', () => {
    const { remote, machines: [a] } = makeTeam(1);
    appendEvents(a!, [ev(who(1), T0)]);
    // A pre-push hook stands in for a writer racing the push: it commits once more and kicks (sets the flag).
    const extra = `${NS}/units/U-1/events/late.json`;
    const late = JSON.stringify(ev(who(1), new Date(T0.getTime() + 5)));
    const hook = path.join(a!, '.git', 'hooks', 'pre-push');
    fs.mkdirSync(path.dirname(hook), { recursive: true });
    fs.writeFileSync(hook, [
      '#!/bin/sh',
      `[ -e .git/hooked ] && exit 0`,
      'touch .git/hooked',
      `printf '%s' '${late}' > ${extra}`,
      `git add ${extra} && git -c user.name=x -c user.email=x@x commit -q -m late -- ${extra}`,
      `touch ${dirtyFile(a!)}`,
      'exit 0',
    ].join('\n'), { mode: 0o755 });
    const r = runSyncLoop(a!);
    expect(r, r.detail).toMatchObject({ ok: true });
    expect(teamGit(remote, 'rev-parse', 'refs/heads/main')).toBe(storeHead(a!));
    expect(fs.existsSync(dirtyFile(a!))).toBe(false);
    expect(pendingCount(a!)).toBe(0);
  });

  it('a foreground push waits for a running push instead of failing at once', async () => {
    const { machines: [a] } = makeTeam(1);
    appendEvents(a!, [ev(who(1), T0)]);
    const lock = pushLockFile(a!);
    const holder = spawn('sh', ['-c', 'sleep 1; rm -f "$0"', lock], { stdio: 'ignore' });
    fs.writeFileSync(lock, JSON.stringify({ pid: holder.pid, at: Date.now() }));
    const t = Date.now();
    const r = pushWithRetry(a!);
    expect(r, r.detail).toMatchObject({ ok: true, pushed: true });
    expect(Date.now() - t).toBeGreaterThanOrEqual(800);
    await new Promise((res) => holder.on('exit', res));
  });
});

describe('fix round 1', () => {
  function seeded() {
    const team = makeTeam(3);
    const [a, b, c] = team.machines;
    appendEvents(b!, [ev(who(2), T0)]);
    appendEvents(b!, [ev(who(2), new Date(T0.getTime() + 1))]);
    expect(pushWithRetry(b!).pushed).toBe(true);
    force(a!);
    force(c!);
    return { ...team, a: a!, b: b!, c: c! };
  }

  function rewrite(remote: string, how: 'rewind' | 'orphan'): void {
    const dir = makeTmpDir('rewriter');
    teamGit(dir, 'clone', '-q', remote, 'c');
    const c = path.join(dir, 'c');
    if (how === 'rewind') teamGit(c, 'reset', '-q', '--hard', 'HEAD~2');
    else {
      teamGit(c, 'checkout', '-q', '--orphan', 'fresh');
      teamGit(c, 'rm', '-q', '-r', '--cached', '.');
      for (const f of fs.readdirSync(c)) if (f !== '.git') fs.rmSync(path.join(c, f), { recursive: true });
      fs.writeFileSync(path.join(c, 'harness-team.yaml'), 'schema: 1\nname: null\n');
      teamGit(c, 'add', 'harness-team.yaml');
    }
    const f = `${NS}/units/U-9/events/new.json`;
    fs.mkdirSync(path.dirname(path.join(c, f)), { recursive: true });
    fs.writeFileSync(path.join(c, f), '{}');
    teamGit(c, 'add', f);
    teamGit(c, '-c', 'user.name=Tess', '-c', 'user.email=tess@example.test', 'commit', '-q', '-m', 'rewrite');
    teamGit(c, 'push', '-q', '-f', 'origin', 'HEAD:refs/heads/main');
  }

  for (const how of ['rewind', 'orphan'] as const) {
    it(`refuses an upstream whose history was rewritten (${how}), keeps local commits and blames no one (R75)`, () => {
      const { remote, a, c } = seeded();
      rewrite(remote, how);
      const before = storeHead(a);
      const mine = ev(who(1), new Date(T0.getTime() + 5));
      appendEvents(a, [mine]);
      const r = force(a);
      expect(r.ok).toBe(false);
      expect(r.detail).toMatch(/history was rewritten upstream/);
      expect(r.detail).toMatch(/restores the old history|join/);
      expect(r.detail).not.toMatch(/Tess|Machine|by /);
      expect(teamGit(a, 'rev-parse', 'refs/heads/main~1')).toBe(before);
      expect(ids(a)).toContain(mine.id);
      // a push is refused the same way, and stays refused: nothing is laundered onto the remote
      expect(pushWithRetry(a).detail).toMatch(/history was rewritten upstream/);
      expect(force(a).detail).toMatch(/history was rewritten upstream/);
      expect(teamGit(remote, 'log', '--format=%an', 'main')).not.toMatch(/Machine 2/);
      // another clone is refused for the same reason, not blamed on a teammate
      expect(force(c).detail).toMatch(/history was rewritten upstream/);
    });
  }

  it('refuses a modified existing event (m3)', () => {
    const { remote, a, b } = seeded();
    const file = readEvents(b, eventsDir(b, NS, 'U-1')).events[0]!.id;
    teammatePushes(remote, { [`${NS}/units/U-1/events/${file}.json`]: '{"edited":true}' });
    expect(force(a).detail).toMatch(/changes github\.com\/acme\/app\/units\/U-1\/events/);
  });

  it('reports a remote rejection at once instead of retrying it as a race (m1)', () => {
    const { remote, machines: [a] } = makeTeam(1);
    const count = path.join(makeTmpDir('hook'), 'n');
    fs.writeFileSync(path.join(remote, 'hooks', 'pre-receive'), `#!/bin/sh\necho x >> ${count}\necho "protected branch" >&2\nexit 1\n`, { mode: 0o755 });
    appendEvents(a!, [ev(who(1), T0)]);
    const r = pushWithRetry(a!);
    expect(r).toMatchObject({ ok: false, pushed: false });
    expect(r.detail).toMatch(/remote rejected/);
    expect(r.detail).not.toMatch(/kept moving/);
    expect(fs.readFileSync(count, 'utf8').trim().split('\n')).toHaveLength(1);
  });

  it('refreshes the push lock before each push and releases it within 3 pushes (R77)', async () => {
    const { machines: [a] } = makeTeam(1);
    appendEvents(a!, [ev(who(1), T0)]);
    const lock = pushLockFile(a!);
    const log = path.join(a!, '.git', 'locklog');
    const got = path.join(a!, '.git', 'waiter-got');
    // every push: log the lock, then land a commit and kick, 8 times
    const hook = path.join(a!, '.git', 'hooks', 'pre-push');
    fs.mkdirSync(path.dirname(hook), { recursive: true });
    fs.writeFileSync(hook, [
      '#!/bin/sh',
      'n=$(cat .git/n 2>/dev/null || echo 0); n=$((n+1)); echo $n > .git/n',
      `cat ${lock} >> ${log}; echo >> ${log}`,
      'sleep 0.1',
      '[ $n -ge 8 ] && exit 0',
      `f=${NS}/units/U-1/events/late$n.json; printf '{}' > $f; git add $f; git -c user.name=x -c user.email=x@x commit -q -m late -- $f`,
      `touch ${dirtyFile(a!)}`,
      'exit 0',
    ].join('\n'), { mode: 0o755 });
    // a waiter that takes the lock the way withLock does (exclusive create) as soon as it is free
    const waiter = spawn('sh', ['-c', `while [ ! -s "$1" ]; do sleep 0.01; done; set -C; while ! { echo "{\\"pid\\":$$,\\"at\\":$(date +%s)000}" > "$0"; } 2>/dev/null; do sleep 0.01; done; cat "$1" | wc -l > "$2"; sleep 0.3; rm -f "$0"`, lock, log, got], { stdio: 'ignore' });
    runSyncLoop(a!);
    await new Promise((r) => waiter.on('exit', r));
    const stamps = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { pid: number; at: number });
    // the waiter got in after at most 3 pushes
    expect(Number(fs.readFileSync(got, 'utf8').trim())).toBeLessThanOrEqual(3);
    expect(Number(fs.readFileSync(got, 'utf8').trim())).toBeGreaterThan(0);
    // within a hold, each push saw a fresher stamp
    for (let i = 1; i < Math.min(3, stamps.length); i++) expect(stamps[i]!.at).toBeGreaterThan(stamps[i - 1]!.at);
  });

  it('a foreground push waits at most a bounded time, then reports pending (R77)', () => {
    const { machines: [a] } = makeTeam(1);
    appendEvents(a!, [ev(who(1), T0)]);
    const holder = spawn('sleep', ['30'], { stdio: 'ignore' });
    try {
      fs.writeFileSync(pushLockFile(a!), JSON.stringify({ pid: holder.pid, at: Date.now() }));
      const t = Date.now();
      const r = pushWithRetry(a!, { lockWaitMs: 500 });
      expect(Date.now() - t).toBeLessThan(3000);
      expect(r).toMatchObject({ ok: true, pushed: false, detail: expect.stringMatching(/^pending/) });
      expect(pendingCount(a!)).toBe(1);
    } finally {
      holder.kill();
    }
  });
});

describe('layout paths (m2, R79)', () => {
  it('classifies right-anchored on the layout tail', () => {
    for (const ok of [
      `${NS}/units/U-1/events/e.json`, `${NS}/ledger/L-1/events/e.json`, `${NS}/units/U-1/docs/plan.md/e.md`,
      `${NS}/units/U-1/docs/reviews/cycle-1.json/e.json`, 'example.com/acme/units/units/U-1/events/e.json',
      'gitlab.com/org/ledger/core/docs/units/U-1/docs/source.md/e.md', 'gitlab.com/acme/units/x/events/ledger/L-1/events/e.json',
    ]) expect(isLayoutPath(ok), ok).toBe(true);
    for (const bad of [
      'github.com/units/U-1/events/e.json', `${NS}/units/U-1/docs/a/b/c.md`, `${NS}/units/U-1/events/x/e.json`,
      `${NS}/ledger/L-1/docs/a/e.md`, `${NS}/units/U-1/docs/notes.md/e.md`, `${NS}/units/U-1/docs/reviews/x.json/e.json`,
      `${NS}/units/U-1/events/e.txt`,
    ]) expect(isLayoutPath(bad), bad).toBe(false);
  });

  const TRICKY = [
    'gitlab.com/org/ledger/core/docs', 'gitlab.com/acme/units/x/events', 'example.com/units/units', 'example.com/a/docs',
    'example.com/a/events', 'example.com/ledger/ledger', 'example.com/x/units/y/docs/z', 'local/web',
  ];

  it('passes every path our writers make, under namespaces holding units, docs, ledger and events segments', () => {
    const { machines: [a, b] } = makeTeam(2);
    for (const ns of TRICKY) {
      const at = new Date(T0.getTime() + TRICKY.indexOf(ns));
      const e = { ...ev(who(2), at), repo: ns };
      const docs = ['source.md', 'requirement.md', 'related.md', 'plan.md', 'digest.md', 'reviews/cycle-1.json'].map((name) => ({
        rel: `${ns}/units/U-1/docs/${name}/${e.id}${path.posix.extname(name)}`, content: 'x',
      }));
      appendEvents(b!, [{ ...created(who(2), at), repo: ns }, e], docs);
      appendEvents(b!, [{ ...ev(who(2), at), repo: ns, unit: null, ledger: 'L-ABCDEF', type: 'ledger.added', data: {} }]);
    }
    expect(pushWithRetry(b!).pushed).toBe(true);
    const r = force(a!);
    expect(r, r.detail).toMatchObject({ ok: true, fetched: true });
    for (const ns of TRICKY) expect(readNamespaceEvents(a!, ns).get('U-1')?.events, ns).toHaveLength(2);
  });

  for (const file of [`${NS}/units/U-1/events/units/Z/events/x.json`, `${NS}/units/U-1/docs/units/Z/docs/digest.md/x.md`]) {
    it(`still refuses a stream nested inside an existing stream (the phantom unit): ${file}`, () => {
      const { remote, machines: [a, b] } = makeTeam(2);
      appendEvents(b!, [ev(who(2), T0)]);
      pushWithRetry(b!);
      force(a!);
      const before = storeHead(a!);
      teammatePushes(remote, { [file]: '{}' });
      expect(force(a!).detail).toMatch(/inside the stream github\.com\/acme\/app\/units\/U-1/);
      expect(storeHead(a!)).toBe(before);
    });
  }
});

describe('push races (R78)', () => {
  it('a push that loses a ref-update race on the remote is retried, not reported', async () => {
    for (let run = 0; run < 3; run++) {
      const { remote, machines: [a] } = makeTeam(1);
      fs.writeFileSync(path.join(remote, 'hooks', 'pre-receive'), '#!/bin/sh\ncat >/dev/null\nsleep 1\n', { mode: 0o755 });
      // a teammate's push enters the slow pre-receive first, and lands first
      const dir = makeTmpDir('racer');
      teamGit(dir, 'clone', '-q', remote, 'c');
      const c = path.join(dir, 'c');
      const f = `${NS}/units/U-5/events/c${run}.json`;
      fs.mkdirSync(path.dirname(path.join(c, f)), { recursive: true });
      fs.writeFileSync(path.join(c, f), '{}');
      teamGit(c, 'add', f);
      teamGit(c, '-c', 'user.name=Tess', '-c', 'user.email=tess@example.test', 'commit', '-q', '-m', 'race');
      const other = spawn('git', ['push', '-q', 'origin', 'main'], { cwd: c, stdio: 'ignore' });
      appendEvents(a!, [ev(who(1), new Date(T0.getTime() + run))]);
      await new Promise((r) => setTimeout(r, 300));
      const p = pushWithRetry(a!);
      await new Promise((r) => other.on('exit', r));
      expect(p, p.detail).toMatchObject({ ok: true, pushed: true });
      expect(teamGit(remote, 'ls-tree', '-r', '--name-only', 'main')).toContain(f);
      expect(pendingCount(a!)).toBe(0);
    }
  }, 60_000);

  it('classifies remote rejections', () => {
    for (const race of ['incorrect old value provided', "cannot lock ref 'refs/heads/main': is at 1 but expected 2", 'failed to update ref', 'stale info']) {
      expect(isPushRace(`!\trefs/heads/main:refs/heads/main\t[remote rejected] (${race})`), race).toBe(true);
    }
    expect(isPushRace('!\trefs/heads/main:refs/heads/main\t[rejected] (fetch first)')).toBe(true);
    expect(isPushRace('!\trefs/heads/main:refs/heads/main\t[remote rejected] (pre-receive hook declined)')).toBe(false);
    expect(isPushRace('!\trefs/heads/main:refs/heads/main\t[remote rejected] (protected branch hook declined)')).toBe(false);
  });
});
