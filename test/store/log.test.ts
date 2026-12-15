import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Actor } from '../../src/team/identity.js';
import { EVENT_SCHEMA, newEventId, type HarnessEvent } from '../../src/store/events.js';
import { ensureStore, eventsDir, readEvents, readNamespaceEvents, storeHead } from '../../src/store/log.js';
import { makeTmpDir, withEnv } from '../helpers/tmp.js';
import { appendEvents } from '../helpers/store.js';

const repoRoot = path.resolve(__dirname, '../..');
const NS = 'github.com/acme/app';

const actor = (email: string, name = 'Ada Lovelace'): Actor => ({ email, name, agent: 's1', machine: 'm1' });

function ev(a: Actor, at: Date, unit = 'U-1', id?: string): HarnessEvent {
  return {
    schema: EVENT_SCHEMA,
    id: id ?? newEventId(at, a),
    repo: NS,
    unit,
    type: 'history.note',
    at: at.toISOString(),
    actor: a,
    data: { text: 'hi' },
  };
}

const gitOut = (root: string, ...args: string[]): string =>
  spawnSync('git', args, { cwd: root, encoding: 'utf8' }).stdout.trim();

function caseInsensitive(): boolean {
  const dir = makeTmpDir('log-case');
  fs.writeFileSync(path.join(dir, 'probe'), '');
  const same = fs.existsSync(path.join(dir, 'PROBE'));
  fs.rmSync(dir, { recursive: true });
  return same;
}

describe('ensureStore', () => {
  it('is idempotent and commits harness-team.yaml once', () => {
    const root = path.join(makeTmpDir('log-t'), 'nested', 'store');
    ensureStore(root);
    ensureStore(root);
    expect(fs.readFileSync(path.join(root, 'harness-team.yaml'), 'utf8')).toBe('schema: 1\nname: null\n');
    expect(gitOut(root, 'rev-list', '--count', 'HEAD')).toBe('1');
    expect(gitOut(root, 'symbolic-ref', '--short', 'HEAD')).toBe('main');
    expect(storeHead(root)).toMatch(/^[0-9a-f]{40}$/);
  });
});

describe('appendEvents', () => {
  it('makes one commit per call with the actor as author', () => {
    const root = makeTmpDir('log-t');
    ensureStore(root);
    const a = actor('ada@example.com');
    const t = new Date('2026-12-14T10:00:00.000Z');
    appendEvents(root, [ev(a, t), ev(a, new Date(t.getTime() + 1))]);
    expect(gitOut(root, 'rev-list', '--count', 'HEAD')).toBe('2');
    expect(gitOut(root, 'log', '-1', '--format=%an <%ae>')).toBe('Ada Lovelace <ada@example.com>');
    expect(readEvents(root, eventsDir(root, NS, 'U-1')).events).toHaveLength(2);
    appendEvents(root, []);
    expect(gitOut(root, 'rev-list', '--count', 'HEAD')).toBe('2');
  });

  it('commits docs alongside events', () => {
    const root = makeTmpDir('log-t');
    ensureStore(root);
    appendEvents(root, [ev(actor('a@x.io'), new Date())], [{ rel: `${NS}/units/U-1/docs/plan.md`, content: 'x' }]);
    expect(gitOut(root, 'status', '--porcelain')).toBe('');
    expect(fs.readFileSync(path.join(root, NS, 'units/U-1/docs/plan.md'), 'utf8')).toBe('x');
  });

  it('removes written files and throws git stderr when the commit fails', () => {
    const root = makeTmpDir('log-t');
    ensureStore(root);
    const hook = path.join(root, '.git', 'hooks', 'pre-commit');
    fs.mkdirSync(path.dirname(hook), { recursive: true });
    fs.writeFileSync(hook, '#!/bin/sh\necho nope-from-hook >&2\nexit 1\n', { mode: 0o755 });
    const e = ev(actor('a@x.io'), new Date());
    expect(() => appendEvents(root, [e])).toThrow(/nope-from-hook/);
    expect(fs.existsSync(path.join(eventsDir(root, NS, 'U-1'), `${e.id}.json`))).toBe(false);
    expect(gitOut(root, 'status', '--porcelain')).toBe('');
  });

  it.skipIf(!caseInsensitive())('a failed commit under a case-variant namespace leaves the store clean (R47)', () => {
    const root = makeTmpDir('log-t');
    ensureStore(root);
    const at = (repo: string, unit: string): HarnessEvent => ({ ...ev(actor('a@x.io'), new Date(), unit), repo });
    appendEvents(root, [at('github.com/acme/web', 'U-1')]);
    fs.writeFileSync(path.join(root, 'theirs.txt'), 'staged by someone else');
    gitOut(root, 'add', 'theirs.txt');
    const other = gitOut(root, 'status', '--porcelain');
    for (const unit of ['U-1', 'U-2']) {
      const ns = 'github.com/Acme/Web';
      try {
        appendEvents(root, [at(ns, unit)], [{ rel: `${ns}/units/${unit}/docs/plan.md`, content: 'x' }]);
      } catch {
        // the write may fail; what it leaves behind is the point
      }
      expect(gitOut(root, 'status', '--porcelain', '--untracked-files=all')).toBe(other);
    }
    gitOut(root, 'reset', '-q', '--', 'theirs.txt');
    fs.rmSync(path.join(root, 'theirs.txt'));
    expect(gitOut(root, 'status', '--porcelain')).toBe('');
  });

  const PATHSPEC_VARS = ['LITERAL', 'GLOB', 'NOGLOB', 'ICASE'].map((name) => `GIT_${name}_PATHSPECS`);
  const pathspecEnvs = [...PATHSPEC_VARS.map((name) => [name]), PATHSPEC_VARS.slice(1, 3), PATHSPEC_VARS.slice(0, 2)];

  it.each(pathspecEnvs.map((vars) => [vars.join(' + '), vars] as const))('a failed commit leaves the store clean with %s set', async (_name, vars) => {
    const root = makeTmpDir('log-t');
    ensureStore(root);
    const hook = path.join(root, '.git', 'hooks', 'pre-commit');
    fs.mkdirSync(path.dirname(hook), { recursive: true });
    fs.writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    await withEnv(Object.fromEntries(vars.map((name) => [name, '1'])), async () => {
      expect(() => appendEvents(root, [ev(actor('a@x.io'), new Date())])).toThrow();
    });
    expect(gitOut(root, 'status', '--porcelain', '--untracked-files=all')).toBe('');
  });

  it.skipIf(!caseInsensitive())('a case-variant path is unstaged with GIT_LITERAL_PATHSPECS set', async () => {
    const root = makeTmpDir('log-t');
    ensureStore(root);
    const at = (repo: string): HarnessEvent => ({ ...ev(actor('a@x.io'), new Date()), repo });
    appendEvents(root, [at('github.com/acme/web')]);
    await withEnv({ GIT_LITERAL_PATHSPECS: '1' }, async () => {
      expect(() => appendEvents(root, [at('github.com/Acme/Web')])).toThrow();
    });
    expect(gitOut(root, 'status', '--porcelain', '--untracked-files=all')).toBe('');
  });

  it.each(['cannot be written', 'could be written', 'has staged changes'])('a failed write never deletes or unstages a file that was there and %s', (kind) => {
    const root = makeTmpDir('log-t');
    ensureStore(root);
    const rel = `${NS}/units/U-1/docs/plan.md`;
    const a = actor('a@x.io');
    appendEvents(root, [ev(a, new Date())], [{ rel, content: 'theirs' }]);
    const file = path.join(root, rel);
    let theirs = 'theirs';
    if (kind === 'cannot be written') fs.chmodSync(file, 0o444);
    if (kind === 'has staged changes') {
      theirs = 'theirs, staged';
      fs.writeFileSync(file, theirs);
      gitOut(root, 'add', '--', rel);
    }
    const before = gitOut(root, 'status', '--porcelain', '--untracked-files=all');
    const hook = path.join(root, '.git', 'hooks', 'pre-commit');
    fs.mkdirSync(path.dirname(hook), { recursive: true });
    fs.writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    expect(() => appendEvents(root, [ev(a, new Date(Date.now() + 1000))], [{ rel, content: 'mine' }])).toThrow();
    expect(fs.readFileSync(file, 'utf8')).toBe(theirs);
    expect(gitOut(root, 'status', '--porcelain', '--untracked-files=all')).toBe(before);
  });

  it('a failed first commit leaves nothing staged', () => {
    const root = makeTmpDir('log-t');
    gitOut(root, 'init', '-q');
    const hook = path.join(root, '.git', 'hooks', 'pre-commit');
    fs.mkdirSync(path.dirname(hook), { recursive: true });
    fs.writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    expect(() => ensureStore(root)).toThrow(/could not commit/);
    expect(gitOut(root, 'status', '--porcelain')).toBe('');
  });

  it('appends from two processes both commit', async () => {
    const dist = path.join(repoRoot, 'dist/store/log.js');
    if (!fs.existsSync(dist)) {
      const b = spawnSync('npm', ['run', 'build'], { cwd: repoRoot, encoding: 'utf8' });
      expect(b.status, b.stderr).toBe(0);
    }
    const root = makeTmpDir('log-t');
    ensureStore(root);
    const script = `
      const [lib, evlib, root, who, n] = process.argv.slice(1);
      const { withWriteLock } = await import(lib);
      const { newEventId } = await import(evlib);
      const actor = { email: who + '@x.io', name: who, agent: 's', machine: 'm' };
      for (let i = 0; i < Number(n); i++) {
        const at = new Date();
        withWriteLock(root, (append) => append([{ schema: 1, id: newEventId(at, actor), repo: '${NS}', unit: 'U-1',
          type: 'history.note', at: at.toISOString(), actor, data: { text: who + i } }]));
      }`;
    const run = (who: string): Promise<number | null> =>
      new Promise((resolve) => {
        const c = spawn(
          process.execPath,
          ['--input-type=module', '-e', script, dist, path.join(repoRoot, 'dist/store/events.js'), root, who, '5'],
          { stdio: 'inherit' },
        );
        c.on('close', resolve);
      });
    const codes = await Promise.all([run('amy'), run('bob')]);
    expect(codes).toEqual([0, 0]);
    expect(gitOut(root, 'rev-list', '--count', 'HEAD')).toBe('11');
    const r = readEvents(root, eventsDir(root, NS, 'U-1'));
    expect(r.skipped).toEqual([]);
    expect(r.events).toHaveLength(10);
    expect(gitOut(root, 'status', '--porcelain')).toBe('');
  }, 60_000);
});

describe('readEvents', () => {
  it('returns events in commit order even when ids sort the other way', () => {
    const root = makeTmpDir('log-t');
    ensureStore(root);
    const a = actor('a@x.io');
    const late = ev(a, new Date('2026-12-14T12:00:00.000Z'));
    const early = ev(a, new Date('2026-12-14T09:00:00.000Z'));
    expect(early.id < late.id).toBe(true);
    appendEvents(root, [late]);
    appendEvents(root, [early]);
    const got = readEvents(root, eventsDir(root, NS, 'U-1')).events.map((e) => e.id);
    expect(got).toEqual([late.id, early.id]);
    // relative dir works too
    expect(readEvents(root, `${NS}/units/U-1/events`).events).toHaveLength(2);
  });

  it('orders by id within one commit', () => {
    const root = makeTmpDir('log-t');
    ensureStore(root);
    const a = actor('a@x.io');
    const t = new Date('2026-12-14T09:00:00.000Z');
    const e1 = ev(a, t);
    const e2 = ev(a, new Date(t.getTime() + 5));
    appendEvents(root, [e2, e1]);
    expect(readEvents(root, eventsDir(root, NS, 'U-1')).events.map((e) => e.id)).toEqual([e1.id, e2.id]);
  });

  it('reports malformed json and schema failures in skipped', () => {
    const root = makeTmpDir('log-t');
    ensureStore(root);
    const dir = eventsDir(root, NS, 'U-1');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'bad.json'), '{not json');
    fs.writeFileSync(path.join(dir, 'odd.json'), '{"schema":2}');
    spawnSync('git', ['add', '.'], { cwd: root });
    spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@x.io', 'commit', '-q', '-m', 'bad'], { cwd: root });
    appendEvents(root, [ev(actor('a@x.io'), new Date())]);
    const r = readEvents(root, dir);
    expect(r.events).toHaveLength(1);
    expect(r.skipped.map((s) => path.basename(s.file)).sort()).toEqual(['bad.json', 'odd.json']);
    expect(r.skipped.every((s) => s.reason.length > 0)).toBe(true);
  });

  it('does not return uncommitted files', () => {
    const root = makeTmpDir('log-t');
    ensureStore(root);
    const dir = eventsDir(root, NS, 'U-1');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'x.json'), '{}');
    expect(readEvents(root, dir)).toEqual({ events: [], skipped: [] });
  });

  const commitAll = (root: string, msg: string, env: Record<string, string> = {}): void => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@x.io', 'commit', '-q', '-am', msg], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, ...env },
    });
    expect(r.status, r.stderr).toBe(0);
  };

  it('a deleted event file is still returned from history', () => {
    const root = makeTmpDir('log-t');
    ensureStore(root);
    const e = ev(actor('a@x.io'), new Date());
    appendEvents(root, [e]);
    const f = path.join(eventsDir(root, NS, 'U-1'), `${e.id}.json`);
    fs.rmSync(f);
    expect(readEvents(root, eventsDir(root, NS, 'U-1')).events.map((x) => x.id)).toEqual([e.id]);
    spawnSync('git', ['rm', '-q', '--cached', '--ignore-unmatch', f], { cwd: root });
    commitAll(root, 'rm');
    const r = readEvents(root, eventsDir(root, NS, 'U-1'));
    expect(r.events.map((x) => x.id)).toEqual([e.id]);
    expect(r.skipped).toEqual([]);
  });

  it('a renamed event file is not lost', () => {
    const root = makeTmpDir('log-t');
    ensureStore(root);
    const e = ev(actor('a@x.io'), new Date());
    appendEvents(root, [e]);
    const dir = eventsDir(root, NS, 'U-1');
    spawnSync('git', ['mv', path.join(dir, `${e.id}.json`), path.join(dir, 'moved.json')], { cwd: root });
    commitAll(root, 'mv');
    const r = readEvents(root, dir);
    expect(r.events.map((x) => x.id)).toEqual([e.id]);
    expect(r.skipped).toEqual([]);
  });

  it('a hand-edited event file returns the committed content', () => {
    const root = makeTmpDir('log-t');
    ensureStore(root);
    const e = ev(actor('a@x.io'), new Date());
    appendEvents(root, [e]);
    const f = path.join(eventsDir(root, NS, 'U-1'), `${e.id}.json`);
    fs.writeFileSync(f, JSON.stringify({ ...e, data: { text: 'tampered' } }));
    expect(readEvents(root, eventsDir(root, NS, 'U-1')).events[0]!.data).toEqual({ text: 'hi' });
  });

  it('git log failure throws', () => {
    const notRepo = makeTmpDir('log-t');
    expect(() => readEvents(notRepo, 'x/events')).toThrow();
    const root = makeTmpDir('log-t');
    ensureStore(root);
    appendEvents(root, [ev(actor('a@x.io'), new Date())]);
    fs.writeFileSync(path.join(root, '.git', 'HEAD'), 'garbage\n');
    expect(() => readEvents(root, eventsDir(root, NS, 'U-1'))).toThrow();
    const empty = makeTmpDir('log-t');
    spawnSync('git', ['init', '-q'], { cwd: empty });
    expect(readEvents(empty, 'x/events')).toEqual({ events: [], skipped: [] });
  });

  it('merge with clock skew keeps parents before children', () => {
    const root = makeTmpDir('log-t');
    ensureStore(root);
    const a = actor('a@x.io');
    const dated = (iso: string, extra: Record<string, string> = {}): Record<string, string> => ({
      GIT_COMMITTER_DATE: iso,
      GIT_AUTHOR_DATE: iso,
      ...extra,
    });
    const g = (iso: string, ...args: string[]): void => {
      const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@x.io', ...args], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, ...dated(iso) },
      });
      expect(r.status, r.stderr).toBe(0);
    };
    const withDate = (iso: string, fn: () => void): void => {
      const prev = { c: process.env.GIT_COMMITTER_DATE, a: process.env.GIT_AUTHOR_DATE };
      process.env.GIT_COMMITTER_DATE = iso;
      process.env.GIT_AUTHOR_DATE = iso;
      try {
        fn();
      } finally {
        for (const [k, v] of [['GIT_COMMITTER_DATE', prev.c], ['GIT_AUTHOR_DATE', prev.a]] as const) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      }
    };
    const e1 = ev(a, new Date('2026-12-14T09:00:00.000Z'));
    const e2 = ev(a, new Date('2026-12-14T09:00:01.000Z'));
    const e3 = ev(a, new Date('2026-12-14T09:00:02.000Z'));
    // Parent e1 is clocked at 10:00; its child e2 on the side branch at 09:00 (skewed earlier).
    withDate('2026-12-14T10:00:00Z', () => appendEvents(root, [e1]));
    g('2026-12-14T10:00:00Z', 'checkout', '-q', '-b', 'side');
    withDate('2026-12-14T09:00:00Z', () => appendEvents(root, [e2]));
    g('2026-12-14T10:00:00Z', 'checkout', '-q', 'main');
    withDate('2026-12-14T10:30:00Z', () => appendEvents(root, [e3]));
    g('2026-12-14T11:00:00Z', 'merge', '-q', '--no-ff', '-m', 'merge', 'side');
    const ids = readEvents(root, eventsDir(root, NS, 'U-1')).events.map((x) => x.id);
    // e1 is the parent of both branches, so it must come first; e2/e3 are siblings in either order.
    expect(ids[0]).toBe(e1.id);
    expect([...ids].sort()).toEqual([e1.id, e2.id, e3.id].sort());
  });
});

describe('readNamespaceEvents', () => {
  function seedStore(units: string[]) {
    const root = makeTmpDir('log-t');
    ensureStore(root);
    const a = actor('a@x.io');
    const b = actor('b@x.io', 'Bea');
    let t = new Date('2026-12-14T09:00:00.000Z').getTime();
    const next = () => new Date((t += 7));
    for (const u of units) {
      appendEvents(root, [ev(a, next(), u), ev(b, next(), u)]);
      appendEvents(root, [ev(b, next(), u)]);
    }
    // one commit holding events for two units, and a malformed file, and a doc json that is not an event
    appendEvents(root, [ev(a, next(), units[0]!), ev(a, next(), units[1]!)]);
    fs.writeFileSync(path.join(eventsDir(root, NS, units[0]!), 'bad.json'), '{nope');
    gitOut(root, 'add', '-A');
    spawnSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x.io', 'commit', '-q', '-m', 'bad'], { cwd: root });
    // history from another namespace must not leak in
    appendEvents(root, [{ ...ev(a, next(), 'U-1'), repo: 'github.com/other/app' }]);
    return root;
  }

  it('matches per-unit readEvents exactly', () => {
    const root = seedStore(['U-1', 'U-2', 'U-3']);
    const all = readNamespaceEvents(root, NS);
    expect([...all.keys()].sort()).toEqual(['U-1', 'U-2', 'U-3']);
    for (const [unit, got] of all) expect(got).toEqual(readEvents(root, eventsDir(root, NS, unit)));
    expect(all.get('U-1')!.skipped).toHaveLength(1);
  });

  it('is empty for an empty store or an unknown namespace', () => {
    const root = makeTmpDir('log-t');
    ensureStore(root);
    expect(readNamespaceEvents(root, NS).size).toBe(0);
    expect(readNamespaceEvents(seedStore(['U-1', 'U-2']), 'nope/x').size).toBe(0);
  });
});

describe('committed paths are data (C1)', () => {
  const a = actor('ada@example.com');
  const t = Date.parse('2026-12-14T10:00:00.000Z');

  function commitRaw(root: string, rel: string, content: string): void {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content);
    spawnSync('git', ['add', '-A'], { cwd: root });
    spawnSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'raw'], { cwd: root });
  }

  function expectEqualReads(root: string, units: string[]): void {
    const all = readNamespaceEvents(root, NS);
    for (const u of units) expect(all.get(u), u).toEqual(readEvents(root, eventsDir(root, NS, u)));
  }

  it.each(['BAD\n1', 'ABC-1\n', '\n', '"U-2"', 'U-2 ', 'tab\t1', 'back\\slash'])('a path with %j does not shift another unit\'s events', (dir) => {
    const root = makeTmpDir('log-t');
    ensureStore(root);
    const before = ev(a, new Date(t), 'U-1');
    appendEvents(root, [before]);
    commitRaw(root, `${NS}/units/${dir}/events/x.json`, '{}');
    const after = ev(a, new Date(t + 1000), 'U-2');
    appendEvents(root, [after]);

    const all = readNamespaceEvents(root, NS);
    expect(all.get('U-1')).toEqual({ events: [before], skipped: [] });
    expect(all.get('U-2')).toEqual({ events: [after], skipped: [] });
    expectEqualReads(root, ['U-1', 'U-2', dir]);
  });

  it('a committed entry that is not a blob does not shift the blobs after it', () => {
    const root = makeTmpDir('log-t');
    ensureStore(root);
    const entry = `${NS}/units/LINK-1/events/link.json`;
    gitOut(root, 'update-index', '--add', '--cacheinfo', `160000,${gitOut(root, 'rev-parse', 'HEAD')},${entry}`);
    gitOut(root, '-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'link');
    const after = ev(a, new Date(t), 'U-2');
    appendEvents(root, [after]);
    expect(readNamespaceEvents(root, NS).get('U-2')).toEqual({ events: [after], skipped: [] });
    expect(readNamespaceEvents(root, NS).get('LINK-1')?.events).toEqual([]);
  });

  it('a file nested under events/ is read by neither reader (R72)', () => {
    const root = makeTmpDir('log-t');
    ensureStore(root);
    const nested = ev(a, new Date(t), 'U-1');
    commitRaw(root, `${NS}/units/U-1/events/more/${nested.id}.json`, JSON.stringify(nested));
    expect(readEvents(root, eventsDir(root, NS, 'U-1'))).toEqual({ events: [], skipped: [] });
    expect(readNamespaceEvents(root, NS).has('U-1')).toBe(false);
  });

  it('a directory name is never a pathspec pattern', () => {
    const root = makeTmpDir('log-t');
    ensureStore(root);
    appendEvents(root, [ev(a, new Date(t), 'U-1')]);
    expect(readEvents(root, eventsDir(root, NS, ':(top)U-*'))).toEqual({ events: [], skipped: [] });
  });

  it('two paths that differ only in bytes that are not UTF-8 stay apart', () => {
    const root = makeTmpDir('log-t');
    ensureStore(root);
    const named = `U-${String.fromCharCode(0xfffd)}`; // what a lossy decode turns the bad byte into
    const mine = ev(a, new Date(t), named);
    appendEvents(root, [mine]);
    const theirs = ev(a, new Date(t + 1000), named);
    const blob = spawnSync('git', ['hash-object', '-w', '--stdin'], { cwd: root, input: JSON.stringify(theirs), encoding: 'utf8' }).stdout.trim();
    const entry = Buffer.concat([Buffer.from(`100644 ${blob}\t${NS}/units/U-`), Buffer.from([0xff]), Buffer.from(`/events/${theirs.id}.json\0`)]);
    expect(spawnSync('git', ['update-index', '-z', '--index-info'], { cwd: root, input: entry }).status).toBe(0);
    gitOut(root, '-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'bytes');
    // The name is no id (R46), so its event is skipped; only its own file is, never the one with the bad byte.
    const got = readNamespaceEvents(root, NS).get(named)!;
    expect(got.events).toEqual([]);
    expect(got.skipped.map((s) => s.file)).toEqual([`${NS}/units/${named}/events/${mine.id}.json`]);
    expectEqualReads(root, [named]);
  });
});
