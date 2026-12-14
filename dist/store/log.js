import fs from 'node:fs';
import path from 'node:path';
import { git } from '../git/exec.js';
import { EventSchema } from './events.js';
import { withLock } from './lock.js';
const TEAM_FILE = 'harness-team.yaml';
const TEAM_FILE_CONTENT = 'schema: 1\nname: null\n';
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: '1' };
const BOT = { name: 'harness', email: 'harness@localhost' };
const lockFile = (root) => path.join(root, '.git', 'harness-write.lock');
function authorArgs(who) {
    return ['-c', `user.name=${who.name}`, '-c', `user.email=${who.email}`, '-c', 'commit.gpgsign=false'];
}
/** Create the store directory, init git (branch main) when needed, and commit harness-team.yaml if absent. */
export function ensureStore(root) {
    fs.mkdirSync(root, { recursive: true });
    if (!fs.existsSync(path.join(root, '.git'))) {
        const r = git(['-c', 'init.defaultBranch=main', 'init', '-q'], root, GIT_ENV);
        if (!r.ok)
            throw new Error(`git init failed in ${root}: ${r.stderr}`);
    }
    const file = path.join(root, TEAM_FILE);
    if (fs.existsSync(file))
        return;
    withLock(lockFile(root), () => {
        if (fs.existsSync(file))
            return;
        fs.writeFileSync(file, TEAM_FILE_CONTENT);
        const add = git(['add', '--', TEAM_FILE], root, GIT_ENV);
        const c = add.ok
            ? git([...authorArgs(BOT), 'commit', '-q', '-m', 'chore: init team store', '--', TEAM_FILE], root, GIT_ENV)
            : add;
        if (!c.ok) {
            fs.rmSync(file, { force: true });
            throw new Error(`could not commit ${TEAM_FILE}: ${c.stderr}`);
        }
    });
}
/** `<root>/<ns>/units/<unit>/events` */
export function eventsDir(root, ns, unit) {
    return path.join(root, ns, 'units', unit, 'events');
}
/** `<root>/<ns>/ledger/<entry>/events` */
export function ledgerEventsDir(root, ns, entry) {
    return path.join(root, ns, 'ledger', entry, 'events');
}
function eventRel(ev) {
    if (ev.ledger)
        return path.join(ev.repo, 'ledger', ev.ledger, 'events', `${ev.id}.json`);
    if (!ev.unit)
        throw new Error(`event ${ev.id} has neither unit nor ledger`);
    return path.join(ev.repo, 'units', ev.unit, 'events', `${ev.id}.json`);
}
/**
 * Write events (and shared docs) and commit them as one commit authored by the
 * first event's actor. Serialized across processes by the store write lock.
 */
export function appendEvents(root, events, docs = [], message) {
    if (events.length === 0)
        return;
    const first = events[0];
    const rels = [...events.map(eventRel), ...docs.map((d) => d.rel)];
    const contents = [...events.map((e) => JSON.stringify(e, null, 2) + '\n'), ...docs.map((d) => d.content)];
    const msg = message ?? `events: ${[...new Set(events.map((e) => e.type))].join(', ')} (${events.length})`;
    withLock(lockFile(root), () => {
        const written = [];
        const cleanup = () => {
            git(['reset', '-q', '--', ...rels], root, GIT_ENV);
            for (const rel of written)
                fs.rmSync(path.join(root, rel), { force: true });
        };
        try {
            rels.forEach((rel, i) => {
                const abs = path.join(root, rel);
                fs.mkdirSync(path.dirname(abs), { recursive: true });
                fs.writeFileSync(abs, contents[i]);
                written.push(rel);
            });
            const add = git(['add', '--', ...rels], root, GIT_ENV);
            if (!add.ok)
                throw new Error(add.stderr);
            const who = { name: first.actor.name || first.actor.email, email: first.actor.email };
            const c = git([...authorArgs(who), 'commit', '-q', '-m', msg, '--', ...rels], root, GIT_ENV);
            if (!c.ok)
                throw new Error(c.stderr);
        }
        catch (e) {
            cleanup();
            throw e instanceof Error ? e : new Error(String(e));
        }
    });
}
/** Undo git's C-style path quoting. */
function unquote(p) {
    if (!(p.length >= 2 && p.startsWith('"') && p.endsWith('"')))
        return p;
    const bytes = [];
    const esc = { n: 10, t: 9, r: 13, '"': 34, '\\': 92, a: 7, b: 8, f: 12, v: 11 };
    const body = p.slice(1, -1);
    for (let i = 0; i < body.length; i++) {
        const ch = body[i];
        if (ch !== '\\') {
            bytes.push(...Buffer.from(ch));
            continue;
        }
        const oct = /^[0-7]{3}/.exec(body.slice(i + 1));
        if (oct) {
            bytes.push(parseInt(oct[0], 8));
            i += 3;
        }
        else {
            bytes.push(esc[body[i + 1]] ?? body.charCodeAt(i + 1));
            i += 1;
        }
    }
    return Buffer.from(bytes).toString('utf8');
}
/**
 * Read events under `dir` (absolute, or relative to root) in commit order; within a
 * commit, by id. Uncommitted files are not returned. Invalid files go to `skipped`.
 */
export function readEvents(root, dir) {
    const events = [];
    const skipped = [];
    const rel = (path.isAbsolute(dir) ? path.relative(root, dir) : dir).split(path.sep).join('/');
    const r = git(['-c', 'core.quotepath=off', 'log', '--reverse', '--format=%x00%H', '--name-only', '--diff-filter=A', '--', rel], root, GIT_ENV);
    if (!r.ok)
        return { events, skipped };
    const prefix = rel.replace(/\/+$/, '') + '/';
    for (const chunk of r.stdout.split('\0')) {
        if (!chunk.trim())
            continue;
        const files = chunk
            .split('\n')
            .slice(1)
            .map((l) => unquote(l.trim()))
            .filter((l) => l.startsWith(prefix) && l.endsWith('.json'))
            .sort((a, b) => path.posix.basename(a).localeCompare(path.posix.basename(b)));
        for (const f of files) {
            let raw;
            try {
                raw = fs.readFileSync(path.join(root, f), 'utf8');
            }
            catch {
                continue; // deleted since
            }
            let json;
            try {
                json = JSON.parse(raw);
            }
            catch (e) {
                skipped.push({ file: f, reason: `invalid json: ${e.message}` });
                continue;
            }
            const p = EventSchema.safeParse(json);
            if (p.success)
                events.push(p.data);
            else
                skipped.push({ file: f, reason: p.error.message });
        }
    }
    return { events, skipped };
}
/** The current commit of the store, or null when there are none. */
export function storeHead(root) {
    const r = git(['rev-parse', '--verify', '-q', 'HEAD'], root, GIT_ENV);
    return r.ok && r.stdout ? r.stdout : null;
}
