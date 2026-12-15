import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { git } from '../git/exec.js';
import { EventSchema, type HarnessEvent } from './events.js';
import { withLock } from './lock.js';

const TEAM_FILE = 'harness-team.yaml';
const TEAM_FILE_CONTENT = 'schema: 1\nname: null\n';
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: '1' };
const BOT = { name: 'harness', email: 'harness@localhost' };
const lockFile = (root: string): string => path.join(root, '.git', 'harness-write.lock');

function authorArgs(who: { name: string; email: string }): string[] {
  return ['-c', `user.name=${who.name}`, '-c', `user.email=${who.email}`, '-c', 'commit.gpgsign=false'];
}

/** Create the store directory, init git (branch main) when needed, and commit harness-team.yaml if absent. */
export function ensureStore(root: string): void {
  fs.mkdirSync(root, { recursive: true });
  if (!fs.existsSync(path.join(root, '.git'))) {
    const r = git(['-c', 'init.defaultBranch=main', 'init', '-q'], root, GIT_ENV);
    if (!r.ok) throw new Error(`git init failed in ${root}: ${r.stderr}`);
  }
  const file = path.join(root, TEAM_FILE);
  if (fs.existsSync(file)) return;
  withLock(lockFile(root), () => {
    if (fs.existsSync(file)) return;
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
export function eventsDir(root: string, ns: string, unit: string): string {
  return path.join(root, ns, 'units', unit, 'events');
}

/** `<root>/<ns>/ledger/<entry>/events` */
export function ledgerEventsDir(root: string, ns: string, entry: string): string {
  return path.join(root, ns, 'ledger', entry, 'events');
}

function eventRel(ev: HarnessEvent): string {
  if (ev.ledger) return path.join(ev.repo, 'ledger', ev.ledger, 'events', `${ev.id}.json`);
  if (!ev.unit) throw new Error(`event ${ev.id} has neither unit nor ledger`);
  return path.join(ev.repo, 'units', ev.unit, 'events', `${ev.id}.json`);
}

/** Commits a batch while the write lock is held. */
export type Append = (events: HarnessEvent[], docs?: Array<{ rel: string; content: string }>, message?: string) => void;

/**
 * Run `fn` holding the store write lock. What `fn` reads from the store is still true when it calls `append`, so
 * any decision a commit depends on (who holds a claim, whether a unit exists) belongs inside `fn`. Not reentrant.
 */
export function withWriteLock<T>(root: string, fn: (append: Append) => T): T {
  return withLock(lockFile(root), () => fn((events, docs, message) => commitBatch(root, events, docs, message)));
}

/**
 * Write events (and shared docs) and commit them as one commit authored by the
 * first event's actor. Serialized across processes by the store write lock.
 */
export function appendEvents(
  root: string,
  events: HarnessEvent[],
  docs: Array<{ rel: string; content: string }> = [],
  message?: string,
): void {
  if (events.length === 0) return;
  withWriteLock(root, (append) => append(events, docs, message));
}

/** The body of appendEvents. The caller holds the write lock. */
function commitBatch(
  root: string,
  events: HarnessEvent[],
  docs: Array<{ rel: string; content: string }> = [],
  message?: string,
): void {
  if (events.length === 0) return;
  const first = events[0]!;
  const rels = [...events.map(eventRel), ...docs.map((d) => d.rel)];
  const contents = [...events.map((e) => JSON.stringify(e, null, 2) + '\n'), ...docs.map((d) => d.content)];
  const msg = message ?? `events: ${[...new Set(events.map((e) => e.type))].join(', ')} (${events.length})`;
  const written: string[] = [];
  const cleanup = (): void => {
    git(['reset', '-q', '--', ...rels], root, GIT_ENV);
    for (const rel of written) fs.rmSync(path.join(root, rel), { force: true });
  };
  try {
    rels.forEach((rel, i) => {
      const abs = path.join(root, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, contents[i]!);
      written.push(rel);
    });
    const add = git(['add', '--', ...rels], root, GIT_ENV);
    if (!add.ok) throw new Error(add.stderr);
    const who = { name: first.actor.name || first.actor.email, email: first.actor.email };
    const c = git([...authorArgs(who), 'commit', '-q', '-m', msg, '--', ...rels], root, GIT_ENV);
    if (!c.ok) throw new Error(c.stderr);
  } catch (e) {
    cleanup();
    throw e instanceof Error ? e : new Error(String(e));
  }
}

/** Undo git's C-style path quoting. */
function unquote(p: string): string {
  if (!(p.length >= 2 && p.startsWith('"') && p.endsWith('"'))) return p;
  const bytes: number[] = [];
  const esc: Record<string, number> = { n: 10, t: 9, r: 13, '"': 34, '\\': 92, a: 7, b: 8, f: 12, v: 11 };
  const body = p.slice(1, -1);
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (ch !== '\\') {
      bytes.push(...Buffer.from(ch));
      continue;
    }
    const oct = /^[0-7]{3}/.exec(body.slice(i + 1));
    if (oct) {
      bytes.push(parseInt(oct[0], 8));
      i += 3;
    } else {
      bytes.push(esc[body[i + 1]!] ?? body.charCodeAt(i + 1));
      i += 1;
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

const BIG = 256 * 1024 * 1024;

function runGit(root: string, args: string[], input?: string): { ok: boolean; out: Buffer; stderr: string } {
  const r = spawnSync('git', args, {
    cwd: root,
    input,
    maxBuffer: BIG,
    env: { ...process.env, ...GIT_ENV, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
  });
  if (r.error) return { ok: false, out: Buffer.alloc(0), stderr: r.error.message };
  return { ok: r.status === 0, out: r.stdout ?? Buffer.alloc(0), stderr: (r.stderr ?? Buffer.alloc(0)).toString('utf8').trim() };
}

/** Read blobs `<sha>:<path>` in one `git cat-file --batch`; null where missing. */
function readBlobs(root: string, specs: string[]): Array<string | null> {
  const r = runGit(root, ['cat-file', '--batch'], specs.map((s) => s + '\n').join(''));
  if (!r.ok) throw new Error(`git cat-file failed: ${r.stderr}`);
  const out: Array<string | null> = [];
  let pos = 0;
  for (let i = 0; i < specs.length; i++) {
    const nl = r.out.indexOf(10, pos);
    if (nl < 0) throw new Error('git cat-file: truncated output');
    const header = r.out.subarray(pos, nl).toString('utf8');
    pos = nl + 1;
    const m = / blob (\d+)$/.exec(header);
    if (!m) {
      out.push(null);
      continue;
    }
    const size = Number(m[1]);
    out.push(r.out.subarray(pos, pos + size).toString('utf8'));
    pos += size + 1;
  }
  return out;
}

interface LogItem { sha: string; file: string }
type ReadResult = { events: HarnessEvent[]; skipped: Array<{ file: string; reason: string }> };

/**
 * Event files added under `rel`, in git history order (topological, oldest
 * first); within a commit, by file name. Null when the store has no commits.
 * `accept` picks which added files count.
 */
function listLogItems(root: string, rel: string, accept: (file: string) => boolean): LogItem[] | null {
  if (storeHead(root) === null) {
    const g = runGit(root, ['rev-parse', '--git-dir']);
    if (!g.ok) throw new Error(`not a usable git repository at ${root}: ${g.stderr}`);
    return null; // no commits yet
  }
  const r = runGit(root, [
    '-c', 'core.quotepath=off', 'log', '--reverse', '--topo-order', '--no-renames',
    '--format=%x00%H', '--name-only', '--diff-filter=A', '--', rel,
  ]);
  if (!r.ok) throw new Error(`git log failed in ${root}: ${r.stderr}`);
  const prefix = rel.replace(/\/+$/, '') + '/';
  const items: LogItem[] = [];
  for (const chunk of r.out.toString('utf8').split('\0')) {
    if (!chunk.trim()) continue;
    const [sha, ...lines] = chunk.split('\n');
    const files = lines
      .map((l) => unquote(l.trim()))
      .filter((l) => l.startsWith(prefix) && l.endsWith('.json') && accept(l))
      .sort((a, b) => path.posix.basename(a).localeCompare(path.posix.basename(b)));
    for (const file of files) items.push({ sha: sha!.trim(), file });
  }
  return items;
}

/** Parse and validate one stream's items (with their blobs, in the same order); duplicates of an event id are dropped. */
function decodeItems(items: LogItem[], blobs: Array<string | null>): ReadResult {
  const events: HarnessEvent[] = [];
  const skipped: ReadResult['skipped'] = [];
  const seen = new Set<string>();
  items.forEach((it, i) => {
    const raw = blobs[i];
    if (raw === null || raw === undefined) {
      skipped.push({ file: it.file, reason: `unreadable blob in commit ${it.sha}` });
      return;
    }
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch (e) {
      skipped.push({ file: it.file, reason: `invalid json: ${(e as Error).message}` });
      return;
    }
    const p = EventSchema.safeParse(json);
    if (!p.success) {
      skipped.push({ file: it.file, reason: p.error.message });
      return;
    }
    if (seen.has(p.data.id)) return; // same event re-added under another path (rename)
    seen.add(p.data.id);
    events.push(p.data);
  });
  return { events, skipped };
}

const relOf = (root: string, dir: string): string =>
  (path.isAbsolute(dir) ? path.relative(root, dir) : dir).split(path.sep).join('/');

/**
 * Read events under `dir` (absolute, or relative to root) in git history order
 * (topological, oldest first); within a commit, by id. Content comes from the
 * commit that added each file, so working-tree edits and uncommitted files are
 * ignored. Invalid files go to `skipped`. Throws if git log fails.
 */
export function readEvents(root: string, dir: string): ReadResult {
  const items = listLogItems(root, relOf(root, dir), () => true);
  if (items === null) return { events: [], skipped: [] };
  return decodeItems(items, items.length ? readBlobs(root, items.map((it) => `${it.sha}:${it.file}`)) : []);
}

/**
 * Read every unit's events under one namespace with a single `git log` and a
 * single `git cat-file`, however many units there are. Each unit's result is
 * exactly what readEvents returns for its events directory. Units with no
 * event files are absent from the map.
 */
export function readNamespaceEvents(root: string, ns: string): Map<string, ReadResult> {
  const out = new Map<string, ReadResult>();
  const base = `${ns.replace(/\/+$/, '')}/units/`;
  const unitOf = (file: string): string | null => /^([^/]+)\/events\/[^/]+$/.exec(file.slice(base.length))?.[1] ?? null;
  const items = listLogItems(root, base.slice(0, -1), (f) => unitOf(f) !== null);
  if (!items || items.length === 0) return out;
  const blobs = readBlobs(root, items.map((it) => `${it.sha}:${it.file}`));
  const groups = new Map<string, { items: LogItem[]; blobs: Array<string | null> }>();
  items.forEach((it, i) => {
    const unit = unitOf(it.file)!;
    const g = groups.get(unit) ?? { items: [], blobs: [] };
    g.items.push(it);
    g.blobs.push(blobs[i]!);
    groups.set(unit, g);
  });
  for (const [unit, g] of groups) out.set(unit, decodeItems(g.items, g.blobs));
  return out;
}

/** The current commit of the store, or null when there are none. */
export function storeHead(root: string): string | null {
  const r = git(['rev-parse', '--verify', '-q', 'HEAD'], root, GIT_ENV);
  return r.ok && r.stdout ? r.stdout : null;
}
