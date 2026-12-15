import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { main, runCli } from '../../src/cli.js';
import { openerCommand, projectHash, startBoard, type BoardOptions } from '../../src/board/server.js';
import type { Snapshot } from '../../src/board/snapshot.js';
import { newEventId, type EventType, type HarnessEvent } from '../../src/store/events.js';
import { ensureStore, writeLockFile } from '../../src/store/log.js';
import type { FetchResult } from '../../src/team/sync.js';
import { pushWithRetry } from '../../src/team/sync.js';
import type { Actor } from '../../src/team/identity.js';
import { appendEvents } from '../helpers/store.js';
import { makeTeam, teamGit } from '../helpers/team.js';
import { makeTmpDir } from '../helpers/tmp.js';

const NS = 'example.test/acme/web';
const jake: Actor = { email: 'jake@example.test', name: 'Jake Nelson', agent: 's-jake', machine: 'm1' };

let seq = 0;
function ev(unit: string, type: EventType, data: unknown, at = new Date(), actor: Actor = jake): HarnessEvent {
  const id = newEventId(at, actor, () => (seq++ % 0x10000).toString(16).padStart(4, '0'));
  return { schema: 1, id, repo: NS, unit, type, at: at.toISOString(), actor, data };
}
const created = { source: { kind: 'ticket', ref: null, pinned: false }, mode: 'standard', base_branch: 'main', tracked: true, kind: 'feature' };

/** A unit at build: created, moved on from define, with a note. */
function addUnit(root: string, id: string): void {
  appendEvents(root, [
    ev(id, 'unit.created', created),
    ev(id, 'stage.advanced', { to: 'build' }),
    ev(id, 'history.note', { text: 'picked the csv\u0007 parser' }),
  ]);
}

/** A folder with stub page files. */
function boardDir(): string {
  const dir = makeTmpDir('board-files');
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>stub board</title>');
  fs.writeFileSync(path.join(dir, 'board.css'), 'body { color: #26302C; }');
  fs.writeFileSync(path.join(dir, 'board.js'), 'export const stub = 1;');
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'not served');
  return dir;
}

function soloStore(): string {
  const root = path.join(makeTmpDir('board-store'), 'store');
  ensureStore(root);
  return root;
}

const open: Array<{ close(): Promise<void> }> = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((b) => b.close()));
});

async function board(opts: Partial<BoardOptions> & { storeRoot: string }) {
  const b = await startBoard({ boardDir: boardDir(), port: 0, intervalSeconds: 3600, staleMinutes: 120, ...opts });
  open.push(b);
  return b;
}

interface Reply { status: number; headers: http.IncomingHttpHeaders; body: string }

/** A raw request, so the Host and Origin headers are exactly what the test says. */
function request(url: string, opts: { method?: string; path?: string; headers?: Record<string, string> } = {}): Promise<Reply> {
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port: Number(u.port), method: opts.method ?? 'GET', path: opts.path ?? '/', headers: { host: u.host, ...opts.headers }, agent: false },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

const REFRESH = { method: 'POST', path: '/api/refresh', headers: { 'x-harness-board': '1' } };

async function snapshot(url: string): Promise<Snapshot> {
  const r = await request(url, { path: '/api/snapshot' });
  expect(r.status).toBe(200);
  return JSON.parse(r.body) as Snapshot;
}

async function refresh(url: string): Promise<Snapshot> {
  const r = await request(url, REFRESH);
  expect(r.status, r.body).toBe(200);
  return JSON.parse(r.body) as Snapshot;
}

/** A team where machine 1 runs the board and machine 2 writes; machine 2's unit reaches the remote. */
function team() {
  const { remote, machines } = makeTeam(2);
  return { remote, boardRoot: machines[0]!, writer: machines[1]! };
}

describe('startBoard', () => {
  it('serves the page and the snapshot', async () => {
    const root = soloStore();
    addUnit(root, 'SIT-1');
    const b = await board({ storeRoot: root });
    const page = await request(b.url);
    expect(page.status).toBe(200);
    expect(page.headers['content-type']).toMatch(/^text\/html/);
    expect(page.body).toContain('stub board');
    const css = await request(b.url, { path: '/board.css' });
    expect(css.headers['content-type']).toMatch(/^text\/css/);
    expect(css.body).toContain('#26302C');
    const js = await request(b.url, { path: '/board.js' });
    expect(js.headers['content-type']).toMatch(/^text\/javascript/);
    const s = await snapshot(b.url);
    expect(s.cards.map((c) => c.id)).toEqual(['SIT-1']);
    expect(s.cards[0]!.stage).toBe('build');
    expect(s.intervalSeconds).toBe(3600);
  });

  it('binds only to 127.0.0.1', async () => {
    const b = await board({ storeRoot: soloStore() });
    expect(b.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect(b.address.address).toBe('127.0.0.1');
    expect(b.address.family).toBe('IPv4');
  });

  it('next free port when 4477 is taken', async () => {
    // The default port itself may be in use by a real board, so the test takes a free port and blocks it.
    const blocker = net.createServer();
    await new Promise<void>((r) => blocker.listen(0, '127.0.0.1', () => r()));
    const taken = (blocker.address() as net.AddressInfo).port;
    try {
      const b = await board({ storeRoot: soloStore(), port: taken });
      const port = Number(new URL(b.url).port);
      expect(port).toBeGreaterThan(taken);
      expect(port).toBeLessThanOrEqual(taken + 20);
    } finally {
      await new Promise<void>((r) => blocker.close(() => r()));
    }
  });

  it('refresh fetches and rebuilds', async () => {
    const t = team();
    const b = await board({ storeRoot: t.boardRoot });
    expect((await refresh(b.url)).cards).toEqual([]);
    addUnit(t.writer, 'SIT-2');
    expect(pushWithRetry(t.writer).pushed).toBe(true);
    expect((await snapshot(b.url)).cards).toEqual([]); // nothing pulled yet
    const s = await refresh(b.url);
    expect(s.cards.map((c) => c.id)).toEqual(['SIT-2']);
    expect(s.syncError).toBeNull();
    expect(s.syncedAt).not.toBeNull();
  });

  it('unreachable remote sets syncError and keeps serving', async () => {
    const t = team();
    const b = await board({ storeRoot: t.boardRoot });
    const first = await refresh(b.url);
    expect(first.syncError).toBeNull();
    const syncedAt = first.syncedAt;
    expect(syncedAt).not.toBeNull();
    // A credential in the url must never reach the page.
    teamGit(t.boardRoot, 'remote', 'set-url', 'origin', `https://ada:hunter2@127.0.0.1:1/${path.basename(t.remote)}`);
    const broken = await refresh(b.url);
    expect(broken.syncError).toMatch(/fetch failed/);
    expect(broken.syncError).not.toContain('hunter2');
    expect(broken.syncedAt).toBe(syncedAt);
    const again = await snapshot(b.url);
    expect(again.syncError).toBe(broken.syncError);
    expect(again.syncedAt).toBe(syncedAt);
    expect((await request(b.url)).status).toBe(200);
    // Fixed: the next good pull clears the error and moves syncedAt on.
    teamGit(t.boardRoot, 'remote', 'set-url', 'origin', t.remote);
    const fixed = await refresh(b.url);
    expect(fixed.syncError).toBeNull();
    expect(Date.parse(fixed.syncedAt!)).toBeGreaterThanOrEqual(Date.parse(syncedAt!));
  });

  it('syncedAt is the last successful pull, not the last attempt', async () => {
    const t = team();
    const b = await board({ storeRoot: t.boardRoot });
    // Before any pull finishes the server has not synced, whatever the fetch stamp says.
    const first = await refresh(b.url);
    teamGit(t.boardRoot, 'remote', 'set-url', 'origin', path.join(makeTmpDir('gone'), 'missing.git'));
    await new Promise((r) => setTimeout(r, 20));
    const failed = await refresh(b.url);
    expect(failed.syncedAt).toBe(first.syncedAt);
    const stamp = Number(fs.readFileSync(path.join(t.boardRoot, '.git', 'harness-fetch.stamp'), 'utf8'));
    expect(stamp).toBeGreaterThan(Date.parse(first.syncedAt!));
  });

  it('a busy write lock defers the merge to the next pull instead of stalling the server (final wave B12)', async () => {
    const t = team();
    const b = await board({ storeRoot: t.boardRoot });
    const first = await refresh(b.url);
    expect(first.syncedAt).not.toBeNull();
    addUnit(t.writer, 'SIT-7');
    expect(pushWithRetry(t.writer).pushed).toBe(true);
    // Another live process holds the store's write lock (a commit in progress).
    const holder = spawn('sleep', ['30'], { stdio: 'ignore' });
    const lock = writeLockFile(t.boardRoot);
    try {
      fs.writeFileSync(lock, JSON.stringify({ pid: holder.pid, at: Date.now() }));
      await new Promise((r) => setTimeout(r, 20));
      const t0 = Date.now();
      const busy = await refresh(b.url);
      expect(Date.now() - t0).toBeLessThan(3000); // was up to 10 s on the event loop
      expect(busy.syncError).toBeNull(); // not an error: it merges on the next pull
      expect(busy.syncedAt).toBe(first.syncedAt);
      expect(busy.cards.map((c) => c.id)).toEqual([]);
    } finally {
      holder.kill('SIGKILL');
      fs.rmSync(lock, { force: true });
    }
    const next = await refresh(b.url);
    expect(next.cards.map((c) => c.id)).toEqual(['SIT-7']);
    expect(Date.parse(next.syncedAt!)).toBeGreaterThan(Date.parse(first.syncedAt!));
  }, 30_000);

  it('answers the snapshot promptly while a fetch hangs', async () => {
    const t = team();
    const marker = `sleep 4${Math.floor(Math.random() * 9)}`;
    teamGit(t.boardRoot, 'config', 'remote.origin.uploadpack', `${marker}; git-upload-pack`);
    const b = await board({ storeRoot: t.boardRoot, fetchTimeoutMs: 60_000 });
    const pending = request(b.url, REFRESH).catch(() => null);
    await new Promise((r) => setTimeout(r, 300)); // the fetch is running in its own process by now
    const started = Date.now();
    const s = await snapshot(b.url);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(s.syncedAt).toBeNull();
    const ps = spawnSync('ps', ['-axo', 'command'], { encoding: 'utf8' }).stdout;
    expect(ps).toContain(marker);
    // Closing kills the hung fetch and everything it started.
    open.splice(open.indexOf(b), 1);
    await b.close();
    await pending;
    await new Promise((r) => setTimeout(r, 200));
    expect(spawnSync('ps', ['-axo', 'command'], { encoding: 'utf8' }).stdout).not.toContain(marker);
  });

  it('times a hung fetch out and reports it', async () => {
    const t = team();
    teamGit(t.boardRoot, 'config', 'remote.origin.uploadpack', 'sleep 30; git-upload-pack');
    const b = await board({ storeRoot: t.boardRoot, fetchTimeoutMs: 500 });
    const s = await refresh(b.url);
    expect(s.syncError).toMatch(/timed out/);
    expect(s.syncedAt).toBeNull();
  });

  it('coalesces concurrent refreshes', async () => {
    let calls = 0;
    let release: () => void = () => undefined;
    const fetch = (): Promise<FetchResult> => {
      calls++;
      return new Promise((r) => {
        release = () => r({ fetched: true, ok: true, detail: 'up to date' });
      });
    };
    const b = await board({ storeRoot: soloStore(), fetch });
    // The first pull starts when the server does.
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toBe(1);
    const replies = Array.from({ length: 5 }, () => request(b.url, REFRESH));
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toBe(1);
    release(); // the first pull ends; one more starts for every refresh that came in meanwhile
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toBe(2);
    release();
    const done = await Promise.all(replies);
    expect(done.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(calls).toBe(2);
  });

  it('rebuilds the snapshot only when the store changes', async () => {
    const root = soloStore();
    addUnit(root, 'SIT-1');
    const b = await board({ storeRoot: root });
    expect(b.builds()).toBe(0);
    await snapshot(b.url);
    await snapshot(b.url);
    await snapshot(b.url);
    expect(b.builds()).toBe(1);
    addUnit(root, 'SIT-3');
    expect((await snapshot(b.url)).cards.map((c) => c.id)).toEqual(['SIT-1', 'SIT-3']);
    expect(b.builds()).toBe(2);
  });
});

describe('GET /api/snapshot?all=1 (R88)', () => {
  it('lists every done unit; the default view leaves old ones out', async () => {
    const root = soloStore();
    const old = new Date(Date.now() - 40 * 86_400_000);
    appendEvents(root, [
      ev('OLD', 'unit.created', created, old),
      ev('OLD', 'stage.advanced', { to: 'wrap_up' }, old),
      ev('OLD', 'report.recorded', { report: { stage: 'wrap_up', cycle: 0, outcome: 'done', summary: 's', questions: [], artifacts: {}, at: old.toISOString() } }, old),
      ev('OLD', 'claim.released', { reason: 'done' }, old),
    ]);
    addUnit(root, 'SIT-1');
    const b = await board({ storeRoot: root });
    const plain = await snapshot(b.url);
    expect(plain.cards.map((c) => c.id)).toEqual(['SIT-1']);
    expect(plain.doneDays).toBe(14);
    expect(plain.projects[0]!.counts.done).toBe(1);
    const r = await request(b.url, { path: '/api/snapshot?all=1' });
    expect(r.status).toBe(200);
    expect(r.headers['content-security-policy']).toMatch(/^default-src 'self'/);
    const all = JSON.parse(r.body) as Snapshot;
    expect(all.cards.map((c) => c.id).sort()).toEqual(['OLD', 'SIT-1']);
    expect(all.doneDays).toBeNull();
    expect(all.cards.find((c) => c.id === 'OLD')!.finishedBy).toEqual({ email: jake.email, name: 'Jake Nelson' });
    // Any other query is the default view; the default view is unchanged by an all request.
    for (const q of ['?all=0', '?all=true', '?x=1', '?all=1&all=1']) {
      expect((JSON.parse((await request(b.url, { path: `/api/snapshot${q}` })).body) as Snapshot).cards.map((c) => c.id), q).toEqual(['SIT-1']);
    }
    expect((await snapshot(b.url)).cards.map((c) => c.id)).toEqual(['SIT-1']);
    // The same Host check applies.
    expect((await request(b.url, { path: '/api/snapshot?all=1', headers: { host: 'evil.test' } })).status).toBe(403);
  });
});

describe('board security', () => {
  it('refuses a Host that is not this server (DNS rebinding)', async () => {
    const b = await board({ storeRoot: soloStore() });
    const port = new URL(b.url).port;
    for (const host of ['evil.test', `evil.test:${port}`, `127.0.0.1:${Number(port) + 1}`, '127.0.0.1', `localhost.evil.test:${port}`]) {
      const r = await request(b.url, { path: '/api/snapshot', headers: { host } });
      expect(r.status, host).toBe(403);
      expect(r.body).not.toContain('"cards"');
    }
    expect((await request(b.url, { headers: { host: `localhost:${port}` } })).status).toBe(200);
    expect((await request(b.url, { headers: { host: `127.0.0.1:${port}` } })).status).toBe(200);
  });

  it('refresh needs the board header and a same-origin Origin', async () => {
    let calls = 0;
    const fetch = async (): Promise<FetchResult> => {
      calls++;
      return { fetched: true, ok: true, detail: 'up to date' };
    };
    const b = await board({ storeRoot: soloStore(), fetch });
    await new Promise((r) => setTimeout(r, 20));
    const before = calls;
    const origin = new URL(b.url).origin;
    expect((await request(b.url, { method: 'POST', path: '/api/refresh' })).status).toBe(403);
    expect((await request(b.url, { method: 'POST', path: '/api/refresh', headers: { 'x-harness-board': '0' } })).status).toBe(403);
    expect((await request(b.url, { ...REFRESH, headers: { ...REFRESH.headers, origin: 'http://evil.test' } })).status).toBe(403);
    expect((await request(b.url, { ...REFRESH, headers: { ...REFRESH.headers, origin: 'null' } })).status).toBe(403);
    expect(calls).toBe(before);
    expect((await request(b.url, { ...REFRESH, headers: { ...REFRESH.headers, origin } })).status).toBe(200);
    expect((await request(b.url, REFRESH)).status).toBe(200);
    expect(calls).toBe(before + 2);
  });

  it('sets the security headers and no CORS headers', async () => {
    const b = await board({ storeRoot: soloStore() });
    for (const p of ['/', '/board.js', '/api/snapshot', '/nope']) {
      const r = await request(b.url, { path: p, headers: { origin: 'http://evil.test' } });
      expect(r.headers['content-security-policy'], p).toBe(
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'",
      );
      expect(r.headers['x-content-type-options']).toBe('nosniff');
      expect(r.headers['referrer-policy']).toBe('no-referrer');
      expect(Object.keys(r.headers).filter((h) => h.startsWith('access-control-'))).toEqual([]);
    }
  });

  it('serves only the exact routes', async () => {
    const b = await board({ storeRoot: soloStore() });
    for (const p of ['/index.html', '/secret.txt', '/../secret.txt', '/%2e%2e/secret.txt', '/board.js/', '//board.js', '/api', '/api/snapshot/x', '/BOARD.JS']) {
      expect((await request(b.url, { path: p })).status, p).toBe(404);
    }
    expect((await request(b.url, { path: '/board.js?v=2' })).status).toBe(200);
  });

  it('any other method returns 405', async () => {
    const b = await board({ storeRoot: soloStore() });
    for (const [method, p] of [['PUT', '/'], ['DELETE', '/api/snapshot'], ['GET', '/api/refresh'], ['POST', '/'], ['PATCH', '/api/refresh']] as const) {
      const r = await request(b.url, { method, path: p, headers: { 'x-harness-board': '1' } });
      expect(r.status, `${method} ${p}`).toBe(405);
    }
  });
});

describe('GET /api/unit/<ns>/<id>', () => {
  it('returns the card, the history lines and the timeline, newest first', async () => {
    const root = soloStore();
    addUnit(root, 'SIT-1');
    const b = await board({ storeRoot: root });
    const r = await request(b.url, { path: `/api/unit/${NS}/SIT-1` });
    expect(r.status, r.body).toBe(200);
    const detail = JSON.parse(r.body) as { card: { id: string; project: string }; history: string[]; timeline: Array<{ at: string; who: string; text: string }> };
    expect(detail.card).toMatchObject({ id: 'SIT-1', project: NS });
    expect(detail.history).toHaveLength(1);
    expect(detail.history[0]).toMatch(/picked the csv parser$/);
    expect(detail.timeline.map((l) => l.text)).toEqual([
      'Jake Nelson noted: picked the csv parser',
      'Jake Nelson moved it from define to build',
      'Jake Nelson started it',
    ]);
    expect(detail.timeline[0]!.who).toBe('Jake Nelson');
    // Each namespace segment may be encoded on its own.
    const encoded = await request(b.url, { path: `/api/unit/${NS.split('/').map(encodeURIComponent).join('/')}/SIT-1` });
    expect(encoded.status).toBe(200);
  });

  it('cleans and caps teammate text', async () => {
    const root = soloStore();
    const evil: Actor = { email: 'eve@example.test', name: `Eve\u001b[31m ${'x'.repeat(500)}`, agent: 's-eve', machine: 'm3' };
    appendEvents(root, [ev('SIT-9', 'unit.created', created, new Date(), evil), ev('SIT-9', 'history.note', { text: `a\nb ${'y'.repeat(5000)}` }, new Date(), evil)]);
    const b = await board({ storeRoot: root });
    const r = await request(b.url, { path: `/api/unit/${NS}/SIT-9` });
    const detail = JSON.parse(r.body) as { history: string[]; timeline: Array<{ who: string; text: string }> };
    for (const line of [...detail.history, ...detail.timeline.flatMap((l) => [l.who, l.text])]) {
      expect(line).not.toMatch(/[\u0000-\u001f\u007f]/);
      expect(line.length).toBeLessThanOrEqual(600);
    }
  });

  it('validates ns and id with the store rules before any path use', async () => {
    const root = soloStore();
    addUnit(root, 'SIT-1');
    const b = await board({ storeRoot: root });
    const bad = [
      '/api/unit/SIT-1', '/api/unit/', `/api/unit/${NS}/`, `/api/unit/${NS}/..`, `/api/unit/${NS}/.hidden`,
      `/api/unit/example.test/.git/web/SIT-1`, `/api/unit/../../SIT-1`, `/api/unit/${NS}/SIT-1%2F..`,
      `/api/unit/example.test%2Facme/web/SIT-1`, `/api/unit/${NS}/SIT%00-1`, `/api/unit/${NS}/%E0%A4%A`,
      `/api/unit/${NS}/SIT-404`, `/api/unit/example.test/other/SIT-1`, `/api/unit/${NS}/SIT-1/events`,
    ];
    for (const p of bad) expect((await request(b.url, { path: p })).status, p).toBe(404);
  });
});

describe('harness board', () => {
  it('closing the terminal (SIGHUP) stops a served board like Ctrl+C (final wave B12)', async () => {
    const root = soloStore();
    const home = makeTmpDir('board-home');
    const env = { ...process.env, HARNESS_HOME: home, HOME: home, HARNESS_VAULT: root, HARNESS_CONFIG: path.join(home, 'config.yaml') };
    const listeners = ['SIGHUP', 'SIGINT', 'SIGTERM'].map((sig) => process.listenerCount(sig));
    let url = '';
    const code = await main(['board', '--no-open'], env, {
      out: (s) => {
        url ||= /http:\/\/\S+/.exec(s)?.[0] ?? '';
        if (/Press Ctrl\+C/.test(s)) setImmediate(() => process.emit('SIGHUP'));
      },
      err: () => {},
    }, makeTmpDir('board-cwd'));
    expect(code).toBe(0);
    expect(['SIGHUP', 'SIGINT', 'SIGTERM'].map((sig) => process.listenerCount(sig))).toEqual(listeners);
    await expect(fetch(new URL('/api/snapshot', url), { headers: { 'X-Harness-Board': '1' } })).rejects.toThrow();
  }, 15_000);

  it('--json prints a snapshot', () => {
    const root = soloStore();
    addUnit(root, 'SIT-1');
    const home = makeTmpDir('board-home');
    const env = { ...process.env, HARNESS_HOME: home, HOME: home, HARNESS_VAULT: root, HARNESS_CONFIG: path.join(home, 'config.yaml') };
    const r = runCli(['board', '--json'], env, makeTmpDir('board-cwd'));
    expect(r.code, r.out).toBe(0);
    const s = JSON.parse(r.out) as Snapshot;
    expect(s.cards.map((c) => c.id)).toEqual(['SIT-1']);
    expect(s.projects.map((p) => p.ns)).toEqual([NS]);
    const other = runCli(['board', '--json', '--project', 'example.test/other/app'], env, makeTmpDir('board-cwd'));
    expect(JSON.parse(other.out).cards).toEqual([]);
    expect(runCli(['board', '--port', 'x'], env).code).toBe(2);
    expect(runCli(['board', '--interval', '0'], env).code).toBe(2);
    expect(runCli(['board', '--project', NS, '--all'], env).code).toBe(2);
  });

  it('opens the url with no shell', () => {
    const url = 'http://127.0.0.1:4477/#/project/example.test/acme/web';
    expect(openerCommand('darwin', url)).toEqual({ command: 'open', args: [url] });
    expect(openerCommand('linux', url)).toEqual({ command: 'xdg-open', args: [url] });
  });

  it('encodes the project hash per segment', () => {
    expect(projectHash('example.test/acme/web')).toBe('#/project/example.test/acme/web');
    expect(projectHash('local/~0a1b2c3d/my dir')).toBe('#/project/local/~0a1b2c3d/my%20dir');
    expect(projectHash(null)).toBe('#/');
  });
});
