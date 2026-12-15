import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { git } from '../git/exec.js';
import { storeEnv } from '../store/repo.js';
import { NET_TIMEOUT_MS, fetchNow, scrubDetail } from '../team/sync.js';
import { buildSnapshot } from './snapshot.js';
import { unitDetail } from './timeline.js';
const HOST = '127.0.0.1';
const PORT_TRIES = 21;
/** A snapshot is rebuilt at least this often even when the store is unchanged: staleness moves with the clock. */
const MIN_REBUILD_MS = 60_000;
const MAX_SYNC_ERROR = 500;
const SECURITY_HEADERS = {
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
};
/** The page files, by exact route. Nothing from the url is ever joined into a path. */
const PAGES = {
    '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
    '/board.css': { file: 'board.css', type: 'text/css; charset=utf-8' },
    '/board.js': { file: 'board.js', type: 'text/javascript; charset=utf-8' },
};
const SNAPSHOT = '/api/snapshot';
/** The one query the snapshot route reads: every done unit gets a card (R88). Anything else is the default view. */
const ALL_QUERY = 'all=1';
const REFRESH = '/api/refresh';
const UNIT = '/api/unit/';
/** The hash a board opens on: one project's board, else the projects page. Each segment is url-encoded. */
export function projectHash(ns) {
    return ns ? `#/project/${ns.split('/').map(encodeURIComponent).join('/')}` : '#/';
}
/** The program that opens a url in the default browser, with the url as its one argument (no shell). */
export function openerCommand(platform, url) {
    return { command: platform === 'darwin' ? 'open' : 'xdg-open', args: [url] };
}
/** Open `url` in the default browser, detached; a missing opener is not an error. */
export function openUrl(url, platform = process.platform) {
    const { command, args } = openerCommand(platform, url);
    try {
        const child = spawn(command, args, { detached: true, stdio: 'ignore', shell: false });
        child.on('error', () => undefined);
        child.unref();
    }
    catch {
        // the url is printed; the user opens it
    }
}
/** Every ref of the store in one local git call: the snapshot's cache key (head, upstream and incoming refs). */
function storeKey(root) {
    const r = git(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', 'refs/remotes', 'refs/harness'], root, storeEnv());
    return r.ok ? r.stdout : `unreadable ${Date.now()}`;
}
function listen(server, port) {
    return new Promise((resolve, reject) => {
        const onError = (e) => {
            server.off('listening', onListening);
            reject(e);
        };
        const onListening = () => {
            server.off('error', onError);
            resolve();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen({ port, host: HOST, exclusive: true });
    });
}
/** Start the board server on the first free port from `port` to `port + 20`, bound to 127.0.0.1 only. */
export async function startBoard(opts) {
    const intervalMs = opts.intervalSeconds * 1000;
    const fetcher = opts.fetch ?? ((signal) => fetchNow(opts.storeRoot, { timeoutMs: opts.fetchTimeoutMs ?? NET_TIMEOUT_MS, signal }));
    const stopper = new AbortController();
    let closed = false;
    // Sync state the server owns: the last successful pull, and the last pull's error.
    let syncedAt = null;
    let pullError = null;
    // One cached snapshot per view: the default (old done units left out) and every done unit (R88).
    const caches = new Map();
    let builds = 0;
    const current = (all = false) => {
        const view = all ? 'all' : 'default';
        const key = storeKey(opts.storeRoot);
        const now = Date.now();
        let cache = caches.get(view);
        if (!cache || cache.key !== key || now - cache.at >= Math.max(MIN_REBUILD_MS, intervalMs)) {
            const snapshot = buildSnapshot(opts.storeRoot, {
                now: new Date(now), staleMinutes: opts.staleMinutes, intervalSeconds: opts.intervalSeconds,
                ...(all ? { doneDays: null } : opts.doneDays === undefined ? {} : { doneDays: opts.doneDays }),
            });
            builds++;
            cache = { key, at: now, snapshot };
            caches.set(view, cache);
        }
        return { ...cache.snapshot, syncedAt, syncError: pullError ?? cache.snapshot.syncError };
    };
    // One pull at a time. A refresh during a pull waits for one more pull after it, shared by every such refresh,
    // so it sees what the remote had when it asked; a timer tick during a pull just joins it.
    let running = null;
    let queued = null;
    const pullOnce = async () => {
        let r;
        try {
            r = await fetcher(stopper.signal);
        }
        catch (e) {
            r = { fetched: false, ok: false, detail: scrubDetail(e.message) };
        }
        if (closed)
            return;
        if (r.deferred)
            return; // the store was busy: the next pull merges; neither synced nor an error
        if (r.ok) {
            syncedAt = new Date().toISOString();
            pullError = null;
        }
        else {
            pullError = scrubDetail(r.detail).slice(0, MAX_SYNC_ERROR);
        }
    };
    const pull = (fresh) => {
        if (closed)
            return Promise.resolve();
        if (!running) {
            running = pullOnce().finally(() => {
                running = null;
            });
            return running;
        }
        if (!fresh)
            return running;
        queued ??= running.then(() => {
            queued = null;
            return pull(false);
        });
        return queued;
    };
    let port = 0;
    const hosts = () => new Set([`${HOST}:${port}`, `localhost:${port}`]);
    const send = (res, status, type, body, extra = {}) => {
        res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': type, ...extra });
        res.end(body);
    };
    const text = (res, status, body, extra = {}) => send(res, status, 'text/plain; charset=utf-8', `${body}\n`, extra);
    const json = (res, value) => send(res, 200, 'application/json; charset=utf-8', JSON.stringify(value));
    const handle = async (req, res) => {
        const host = (req.headers.host ?? '').toLowerCase();
        if (!hosts().has(host))
            return text(res, 403, 'Forbidden: this board answers only on its own address.');
        const url = req.url ?? '';
        const mark = url.indexOf('?');
        const route = mark < 0 ? url : url.slice(0, mark);
        const query = mark < 0 ? '' : url.slice(mark + 1);
        const method = req.method ?? '';
        if (route === REFRESH) {
            if (method !== 'POST')
                return text(res, 405, 'Method not allowed.', { Allow: 'POST' });
            const origin = req.headers.origin;
            if (req.headers['x-harness-board'] !== '1' || (origin !== undefined && origin !== `http://${host}`)) {
                return text(res, 403, 'Forbidden: refresh only from the board page.');
            }
            await pull(true);
            return json(res, current());
        }
        const page = PAGES[route];
        const known = page !== undefined || route === SNAPSHOT || route.startsWith(UNIT);
        if (method !== 'GET')
            return known ? text(res, 405, 'Method not allowed.', { Allow: 'GET' }) : text(res, 405, 'Method not allowed.');
        if (page) {
            let body;
            try {
                body = await readFile(path.join(opts.boardDir, page.file));
            }
            catch {
                return text(res, 404, 'Not found.');
            }
            return send(res, 200, page.type, body);
        }
        if (route === SNAPSHOT)
            return json(res, current(query === ALL_QUERY));
        if (route.startsWith(UNIT)) {
            const parts = route.slice(UNIT.length).split('/');
            let decoded;
            try {
                decoded = parts.map((p) => decodeURIComponent(p));
            }
            catch {
                return text(res, 404, 'Not found.');
            }
            // An encoded slash would move a segment boundary: refused, as is anything the store's rules refuse.
            if (decoded.length < 2 || decoded.some((p) => p.includes('/')))
                return text(res, 404, 'Not found.');
            const id = decoded.pop();
            const detail = unitDetail(opts.storeRoot, decoded.join('/'), id, current());
            return detail ? json(res, detail) : text(res, 404, 'Not found.');
        }
        return text(res, 404, 'Not found.');
    };
    const server = http.createServer((req, res) => {
        handle(req, res).catch(() => {
            if (!res.headersSent)
                text(res, 500, 'The board could not answer.');
            else
                res.destroy();
        });
    });
    let bound = false;
    let lastError = null;
    for (let i = 0; i < (opts.port === 0 ? 1 : PORT_TRIES) && opts.port + i <= 65_535; i++) {
        try {
            await listen(server, opts.port + i);
            bound = true;
            break;
        }
        catch (e) {
            lastError = e;
            if (e.code !== 'EADDRINUSE')
                break;
        }
    }
    if (!bound) {
        const range = opts.port === 0 ? 'any port' : `ports ${opts.port} to ${Math.min(opts.port + PORT_TRIES - 1, 65_535)}`;
        throw new Error(`Couldn't start the board on 127.0.0.1 (${range}): ${lastError?.message ?? 'no port free'}`);
    }
    const address = server.address();
    port = address.port;
    const timer = setInterval(() => void pull(false), intervalMs);
    void pull(false);
    return {
        url: `http://${HOST}:${port}/`,
        address,
        builds: () => builds,
        async close() {
            if (closed)
                return;
            closed = true;
            clearInterval(timer);
            stopper.abort();
            const stopped = new Promise((resolve) => server.close(() => resolve()));
            server.closeAllConnections();
            await Promise.allSettled([running, queued, stopped]);
        },
    };
}
