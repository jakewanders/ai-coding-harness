import { isUtf8 } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { git } from '../git/exec.js';
import { EventSchema, type HarnessEvent } from './events.js';
import { withLock } from './lock.js';
import { STORE_BOT as BOT, repairStore, storeEnv, storeProblem, storeRef } from './repo.js';

export const TEAM_FILE = 'harness-team.yaml';
const TEAM_FILE_CONTENT = 'schema: 1\nname: null\n';
const GIT_ENV = (): NodeJS.ProcessEnv => storeEnv();
// For a pathspec with magic in it: whatever the caller's environment says, only the magic written there applies.
const MAGIC_ENV = (): NodeJS.ProcessEnv => ({
  ...storeEnv(),
  GIT_LITERAL_PATHSPECS: '0', GIT_GLOB_PATHSPECS: '0', GIT_NOGLOB_PATHSPECS: '0', GIT_ICASE_PATHSPECS: '0',
});
/** The store's write lock file. */
export const writeLockFile = (root: string): string => path.join(root, '.git', 'harness-write.lock');
const lockFile = writeLockFile;

function authorArgs(who: { name: string; email: string }): string[] {
  return ['-c', `user.name=${who.name}`, '-c', `user.email=${who.email}`, '-c', 'commit.gpgsign=false'];
}

/**
 * Create the store directory, init git (branch main) when needed, and commit harness-team.yaml if absent. A git
 * repository that already has commits but no harness-team.yaml is someone's project, not a store: refused,
 * untouched (R76).
 */
export function ensureStore(root: string): void {
  if (!fs.existsSync(path.join(root, '.git'))) {
    const inside = enclosingWorkTree(root);
    if (inside) {
      throw new Error(`refused to write: ${root} is not a team store (it is inside the git repository at ${inside}); set HARNESS_VAULT or team.path to the team store`);
    }
    fs.mkdirSync(root, { recursive: true });
    const r = git(['-c', 'init.defaultBranch=main', 'init', '-q'], root, GIT_ENV());
    if (!r.ok) throw new Error(`git init failed in ${root}: ${r.stderr}`);
  }
  const file = path.join(root, TEAM_FILE);
  if (fs.existsSync(file)) return;
  if (git(['rev-parse', '--verify', '-q', 'HEAD^{commit}'], root, GIT_ENV()).ok) {
    throw new Error(`${root} is not a team store (a git repository with commits and no ${TEAM_FILE}); set HARNESS_VAULT or team.path to the team store`);
  }
  withLock(lockFile(root), () => {
    if (fs.existsSync(file)) return;
    fs.writeFileSync(file, TEAM_FILE_CONTENT);
    const add = git(['add', '-f', '--', TEAM_FILE], root, GIT_ENV());
    const c = add.ok
      ? git([...authorArgs(BOT), 'commit', '-q', '-m', 'chore: init team store', '--', TEAM_FILE], root, GIT_ENV())
      : add;
    if (!c.ok) {
      git(['reset', '-q', '--', TEAM_FILE], root, GIT_ENV());
      fs.rmSync(file, { force: true });
      throw new Error(`could not commit ${TEAM_FILE}: ${c.stderr}`);
    }
  });
}

/**
 * The top of the git work tree `root` would be created inside, or null. A new store is never made inside one (a
 * project, or another store): a mis-set vault is refused instead of growing a nested repository (R76). A folder that
 * work tree ignores (a dotfiles repo at home ignoring `.harness/`) is not part of it, so it is allowed.
 */
export function enclosingWorkTree(root: string): string | null {
  let dir = path.resolve(root);
  while (!fs.existsSync(dir)) {
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
  const top = git(['rev-parse', '--show-toplevel'], dir, GIT_ENV());
  if (!top.ok || !top.stdout) return null;
  let rel = path.relative(fs.realpathSync(top.stdout), path.join(fs.realpathSync(dir), path.relative(dir, path.resolve(root))));
  if (rel === '' || rel.startsWith('..')) return top.stdout;
  rel = rel.split(path.sep).join('/');
  const ignored = git(['check-ignore', '-q', '--no-index', '--', `${rel}/`], top.stdout, GIT_ENV());
  return ignored.ok ? null : top.stdout;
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

/**
 * The namespace whose `units/` or `ledger/` folder `ns` would sit inside, when that folder holds streams in the
 * store: `<a>/units/<b>/...` under an `<a>/units` with a unit in it. Writing there would put files inside another
 * repo's streams. Checked for typed namespaces only (R74): a namespace derived from a remote is never refused, and
 * the exact-depth readers keep both streams apart.
 */
export function enclosingNamespace(root: string, ns: string): { ns: string; folder: string } | null {
  const segments = ns.split('/');
  // A strict prefix, then `units` or `ledger`, then at least one more segment of ns.
  for (let i = 1; i < segments.length - 1; i++) {
    const folder = segments[i]!;
    if (folder !== 'units' && folder !== 'ledger') continue;
    const outer = segments.slice(0, i).join('/');
    if (holdsStreams(path.join(root, outer, folder))) return { ns: outer, folder };
  }
  return null;
}

/** Whether `dir` is a `units/` or `ledger/` folder: some folder in it has an `events` folder. */
function holdsStreams(dir: string): boolean {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .some((e) => e.isDirectory() && fs.lstatSync(path.join(dir, e.name, 'events'), { throwIfNoEntry: false })?.isDirectory());
  } catch {
    return false; // not there: nothing to collide with
  }
}

/** Commits a batch while the write lock is held. */
export type Append = (events: HarnessEvent[], docs?: Array<{ rel: string; content: string }>, message?: string) => void;

/**
 * Run `fn` holding the store write lock. What `fn` reads from the store is still true when it calls `append`, so
 * any decision a commit depends on (who holds a claim, whether a unit exists) belongs inside `fn`. Not reentrant.
 * A rebase left behind by a killed sync is undone first, so nothing is ever committed on a detached HEAD.
 * `waitMs` bounds the wait for a busy lock (default 10 s); past it, this throws and nothing is written.
 */
export function withWriteLock<T>(root: string, fn: (append: Append) => T, opts: { waitMs?: number } = {}): T {
  const problem = storeProblem(root);
  if (problem) throw new Error(`refused to write: ${problem}`);
  return withLock(lockFile(root), () => {
    repairStore(root);
    return fn((events, docs, message) => commitBatch(root, events, docs, message));
  }, opts.waitMs === undefined ? {} : { waitMs: opts.waitMs });
}

/**
 * Create the folders of `rel` under the store root one at a time, refusing any that is a symlink or not a folder:
 * a pulled team store is teammate-controlled, and following a link would write outside it (closing review I1).
 */
function makeStoreDirs(root: string, rel: string): void {
  const segments = path.dirname(rel).split(/[\\/]/).filter((s) => s && s !== '.');
  let cur = root;
  for (const seg of segments) {
    if (seg === '..') throw new Error(`refused to write ${rel}: it leaves the team store`);
    cur = path.join(cur, seg);
    const st = fs.lstatSync(cur, { throwIfNoEntry: false });
    if (!st) {
      fs.mkdirSync(cur);
      continue;
    }
    if (st.isSymbolicLink()) throw new Error(`refused to write ${rel}: ${path.relative(root, cur)} in the team store is a symbolic link`);
    if (!st.isDirectory()) throw new Error(`refused to write ${rel}: ${path.relative(root, cur)} in the team store is not a folder`);
  }
  const file = fs.lstatSync(path.join(root, rel), { throwIfNoEntry: false });
  if (file?.isSymbolicLink()) throw new Error(`refused to write ${rel}: it is a symbolic link in the team store`);
}

/** Write events and docs as one commit authored by the first event's actor. The caller holds the write lock. */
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
  const created: string[] = [];
  const cleanup = (): void => {
    if (created.length === 0) return; // and a reset without paths would unstage everything
    // With core.ignorecase git records a path in the case it already knows, so match ours without case (R47). Every
    // path ends in a fresh event id, so this reaches no one else's.
    git(['reset', '-q', '--', ...created.map((rel) => `:(icase,literal)${rel}`)], root, MAGIC_ENV());
    for (const rel of created) fs.rmSync(path.join(root, rel), { force: true });
  };
  try {
    rels.forEach((rel, i) => {
      const abs = path.join(root, rel);
      makeStoreDirs(root, rel);
      const fd = fs.openSync(abs, 'wx'); // never over a file that is there: cleanup may only delete what this created
      created.push(rel);
      try {
        fs.writeFileSync(fd, contents[i]!);
      } finally {
        fs.closeSync(fd);
      }
    });
    const add = git(['add', '-f', '--', ...rels], root, GIT_ENV());
    if (!add.ok) throw new Error(add.stderr);
    const who = { name: first.actor.name || first.actor.email, email: first.actor.email };
    const c = git([...authorArgs(who), 'commit', '-q', '-m', msg, '--', ...rels], root, GIT_ENV());
    if (!c.ok) throw new Error(c.stderr);
  } catch (e) {
    cleanup();
    throw e instanceof Error ? e : new Error(String(e));
  }
}

const BIG = 256 * 1024 * 1024;

function runGit(root: string, args: string[], input?: string): { ok: boolean; out: Buffer; stderr: string } {
  const r = spawnSync('git', args, {
    cwd: root,
    input,
    maxBuffer: BIG,
    env: { ...process.env, ...GIT_ENV(), GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
  });
  if (r.error) return { ok: false, out: Buffer.alloc(0), stderr: r.error.message };
  return { ok: r.status === 0, out: r.stdout ?? Buffer.alloc(0), stderr: (r.stderr ?? Buffer.alloc(0)).toString('utf8').trim() };
}

/**
 * Read objects by id in one `git cat-file --batch`; null where one is missing or is not a blob. Ids hold no
 * whitespace, so unlike `<commit>:<path>` specs they can't break the one-request-per-line input.
 */
function readBlobs(root: string, oids: string[]): Array<string | null> {
  const r = runGit(root, ['cat-file', '--batch'], oids.map((s) => s + '\n').join(''));
  if (!r.ok) throw new Error(`git cat-file failed: ${r.stderr}`);
  const out: Array<string | null> = [];
  let pos = 0;
  for (let i = 0; i < oids.length; i++) {
    const nl = r.out.indexOf(10, pos);
    if (nl < 0) throw new Error('git cat-file: truncated output');
    const header = r.out.subarray(pos, nl).toString('utf8');
    pos = nl + 1;
    const m = / (\w+) (\d+)$/.exec(header);
    if (!m) {
      out.push(null); // missing: a header with no content
      continue;
    }
    const size = Number(m[2]);
    out.push(m[1] === 'blob' ? r.out.subarray(pos, pos + size).toString('utf8') : null);
    pos += size + 1;
  }
  return out;
}

interface LogItem { sha: string; file: string; blob: string }
type ReadResult = { events: HarnessEvent[]; skipped: Array<{ file: string; reason: string }> };

/**
 * A committed path from its bytes (held as latin1), losslessly. A segment that is not UTF-8 gets a NUL in front,
 * which no path holds and no id accepts, so it can never read as another path.
 */
function decodePath(raw: string): string {
  return raw
    .split('/')
    .map((segment) => {
      const bytes = Buffer.from(segment, 'latin1');
      return isUtf8(bytes) ? bytes.toString('utf8') : `\0${segment}`;
    })
    .join('/');
}

/**
 * Event files added under `rel`, in git history order (topological, oldest
 * first); within a commit, by file name. Null when the store has no commits.
 * `accept` picks which added files count.
 */
function listLogItems(root: string, rel: string, accept: (file: string) => boolean): LogItem[] | null {
  const tip = storeHead(root);
  if (tip === null) {
    const g = runGit(root, ['rev-parse', '--git-dir']);
    if (!g.ok) throw new Error(`not a usable git repository at ${root}: ${g.stderr}`);
    return null; // no commits yet
  }
  const r = runGit(root, [
    '--literal-pathspecs', 'log', '--no-show-signature', '--reverse', '--topo-order', '--no-renames',
    '--raw', '--no-abbrev', '-z', '--format=%H', '--diff-filter=A', tip, '--', rel,
  ]);
  if (!r.ok) throw new Error(`git log failed in ${root}: ${r.stderr}`);
  const prefix = rel.replace(/\/+$/, '') + '/';
  const items: LogItem[] = [];
  let sha = '';
  let added: LogItem[] = [];
  const endCommit = (): void => {
    // A loop, not a spread: one commit can add more files than a call takes arguments.
    for (const it of added.sort((a, b) => path.posix.basename(a.file).localeCompare(path.posix.basename(b.file)))) items.push(it);
    added = [];
  };
  // NUL-delimited: a commit id, or a raw diff line followed by its path. The path is taken as it is, whatever it holds.
  const fields = r.out.toString('latin1').split('\0');
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i]!.replace(/^\n+/, '');
    if (!field) continue;
    const blob = /^:\d+ \d+ [0-9a-f]+ ([0-9a-f]+) A$/.exec(field)?.[1];
    if (blob) {
      const file = decodePath(fields[++i] ?? '');
      if (file.startsWith(prefix) && file.endsWith('.json') && accept(file)) added.push({ sha, file, blob });
    } else if (/^[0-9a-f]{40,64}$/.test(field)) {
      endCommit();
      sha = field;
    } else {
      throw new Error(`git log in ${root}: unexpected output`);
    }
  }
  endCommit();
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
    let p: ReturnType<typeof EventSchema.safeParse>;
    try {
      p = EventSchema.safeParse(json);
      if (!p.success) {
        skipped.push({ file: it.file, reason: p.error.message });
        return;
      }
    } catch (e) {
      skipped.push({ file: it.file, reason: `could not be checked: ${(e as Error).message}` });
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
  // Only files directly in the folder: anything deeper is not a layout path (closing review I2).
  const prefix = relOf(root, dir).replace(/\/+$/, '') + '/';
  const items = listLogItems(root, prefix.slice(0, -1), (f) => !f.slice(prefix.length).includes('/'));
  if (items === null) return { events: [], skipped: [] };
  return decodeItems(items, items.length ? readBlobs(root, items.map((it) => it.blob)) : []);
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
  // Exactly `<ns>/units/<id>/events/<file>.json`: a file at any other depth belongs to no unit (closing review I2).
  const unitOf = (file: string): string | null => /^([^/]+)\/events\/[^/]+$/.exec(file.slice(base.length))?.[1] ?? null;
  const items = listLogItems(root, base.slice(0, -1), (f) => unitOf(f) !== null);
  if (!items || items.length === 0) return out;
  const blobs = readBlobs(root, items.map((it) => it.blob));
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

/**
 * Every ledger event of one namespace, `<ns>/ledger/<id>/events/<file>.json` and nothing at another depth, in git
 * history order, with a single `git log` and a single `git cat-file`.
 */
export function readLedgerEvents(root: string, ns: string): ReadResult {
  const base = `${ns.replace(/\/+$/, '')}/ledger/`;
  const items = listLogItems(root, base.slice(0, -1), (f) => /^[^/]+\/events\/[^/]+$/.test(f.slice(base.length)));
  if (items === null) return { events: [], skipped: [] };
  return decodeItems(items, items.length ? readBlobs(root, items.map((it) => it.blob)) : []);
}

/**
 * Every path committed at the store's tip (see storeHead), decoded like a committed path; none when it has no
 * commits yet. Read from the commit, not the index, which a rebase in progress rewrites.
 */
export function trackedFiles(root: string): string[] {
  const tip = storeHead(root);
  if (tip === null) return [];
  const r = runGit(root, ['ls-tree', '-r', '-z', '--name-only', '--full-tree', tip]);
  if (!r.ok) throw new Error(`git ls-tree failed in ${root}: ${r.stderr}`);
  return r.out.toString('latin1').split('\0').filter(Boolean).map(decodePath);
}

/**
 * The current commit of the store's branch, or null when there are none. While a rebase runs HEAD is detached on
 * half-rebased history; the branch still holds every local commit, so this (and every reader) reads the branch.
 */
export function storeHead(root: string): string | null {
  const r = git(['rev-parse', '--verify', '-q', `${storeRef(root)}^{commit}`], root, GIT_ENV());
  return r.ok && r.stdout ? r.stdout : null;
}
