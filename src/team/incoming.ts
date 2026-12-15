import { isUtf8 } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { isSafeId } from '../store/local.js';
import { SHARED_DOCS } from '../store/workdir.js';
import { isSafeNamespace } from '../store/paths.js';
import { storeEnv } from '../store/repo.js';

/**
 * Checks a range of commits fetched from the team remote before any of it lands in the store (R73). A team store
 * is teammate-controlled: one pushed `.gitattributes`, `.gitignore`, symlink or in-place edit would break or
 * corrupt every machine's writes and reads (closing review I1, m1, m2). Honest builds only ever add new files at
 * layout paths, so that is all this accepts.
 */

const TEAM_FILE = 'harness-team.yaml';
const FILE_SEGMENT = /^(?!\.)[A-Za-z0-9._-]+$/;
const GIT_META = /^\.git(?:attributes|ignore|modules)$/i;
const MAX_TEXT = 80;

export type Verdict = { ok: true; commits: number } | { ok: false; detail: string };

/** Untrusted text from a teammate's commit, made safe to show: no control or format characters, capped. */
export function safeShow(text: string): string {
  const clean = text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu, '').trim();
  return clean.length > MAX_TEXT ? `${clean.slice(0, MAX_TEXT - 1)}…` : clean;
}

/** A path from its raw bytes (held as latin1); null when it is not UTF-8, which no layout path can be. */
function decode(raw: string): string | null {
  const bytes = Buffer.from(raw, 'latin1');
  return isUtf8(bytes) ? bytes.toString('utf8') : null;
}

/** Where a layout path belongs: its namespace and its stream folder (`<ns>/units/<id>` or `<ns>/ledger/<id>`). */
export interface LayoutPlace { ns: string; stream: string }

const REVIEW = /^cycle-\d+\.json$/;

/**
 * Where `file` sits in the layout, or null when no writer makes such a path (R79). Matched from the right on the
 * exact tails writers produce, never by the first `units`, `ledger` or `docs` segment, so a namespace derived from
 * a remote may hold any of those words:
 * - `<ns>/units/<id>/events/<f>.json` and `<ns>/ledger/<id>/events/<f>.json`
 * - `<ns>/units/<id>/docs/<name>/<f>`, with `<name>` a shared doc (`reviews/cycle-<n>.json` included)
 * The namespace passes the namespace rule with at least two segments; the id passes the id rule.
 */
export function classifyPath(file: string): LayoutPlace | null {
  const parts = file.split('/');
  const n = parts.length;
  if (!FILE_SEGMENT.test(parts[n - 1] ?? '')) return null;
  const place = (folderAt: number): LayoutPlace | null => {
    const ns = parts.slice(0, folderAt).join('/');
    const id = parts[folderAt + 1] ?? '';
    if (folderAt < 2 || !isSafeNamespace(ns) || !isSafeId(id)) return null;
    return { ns, stream: `${ns}/${parts[folderAt]}/${id}` };
  };
  // events: <ns>/(units|ledger)/<id>/events/<f>.json
  if (n >= 6 && parts[n - 2] === 'events' && (parts[n - 4] === 'units' || parts[n - 4] === 'ledger') && parts[n - 1]!.endsWith('.json')) {
    return place(n - 4);
  }
  // docs: <ns>/units/<id>/docs/<shared doc>/<f>
  if (n >= 7 && parts[n - 3] === 'docs' && parts[n - 5] === 'units' && SHARED_DOCS.includes(parts[n - 2]!)) return place(n - 5);
  // reviews: <ns>/units/<id>/docs/reviews/cycle-<n>.json/<f>
  if (n >= 8 && parts[n - 4] === 'docs' && parts[n - 3] === 'reviews' && REVIEW.test(parts[n - 2]!) && parts[n - 6] === 'units') {
    return place(n - 6);
  }
  return null;
}

/** Whether `file` is a path the engine writes (see classifyPath). */
export function isLayoutPath(file: string): boolean {
  return classifyPath(file) !== null;
}

/**
 * The existing stream whose `events` or `docs` folder `ns` passes through, or null. Such a namespace would read as
 * a phantom unit inside another unit (findDigests and the readers match from the right), so it is refused; a
 * namespace that merely holds a `units` or `ledger` word is not.
 */
function enclosingStream(ns: string, streams: Set<string>): string | null {
  const parts = ns.split('/');
  for (let i = 2; i + 2 < parts.length; i++) {
    if (parts[i] !== 'units' && parts[i] !== 'ledger') continue;
    const stream = parts.slice(0, i + 2).join('/');
    if ((parts[i + 2] === 'events' || parts[i + 2] === 'docs') && streams.has(stream)) return stream;
  }
  return null;
}

/** Every folder prefix of a path: `a/b/c` gives `a` and `a/b`. */
function folders(file: string): string[] {
  const parts = file.split('/');
  return parts.slice(1).map((_, i) => parts.slice(0, i + 1).join('/'));
}

function run(root: string, args: string[]): { ok: boolean; out: Buffer; stderr: string } {
  const r = spawnSync('git', args, {
    cwd: root,
    maxBuffer: 256 * 1024 * 1024,
    env: { ...process.env, ...storeEnv(), GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
  });
  if (r.error) return { ok: false, out: Buffer.alloc(0), stderr: r.error.message };
  return { ok: r.status === 0, out: r.stdout ?? Buffer.alloc(0), stderr: (r.stderr ?? Buffer.alloc(0)).toString('utf8').trim() };
}

interface Incoming {
  sha: string;
  parents: string[];
  author: string;
  changes: Array<{ oldMode: string; newMode: string; status: string; path: string | null; raw: string }>;
}

/** The commits in `base..up` (all of `up` when base is null), oldest first, each with its raw diff to its first parent. */
function incomingCommits(root: string, base: string | null, up: string): Incoming[] {
  const range = base ? [up, `^${base}`] : [up];
  const r = run(root, [
    'log', '--no-show-signature', '--reverse', '--topo-order', '--no-renames', '--root', '--raw', '--no-abbrev', '-z',
    '--format=%H%x09%P%x09%an <%ae>', ...range, '--',
  ]);
  if (!r.ok) throw new Error(`git log failed in ${root}: ${r.stderr}`);
  const out: Incoming[] = [];
  const fields = r.out.toString('latin1').split('\0');
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i]!.replace(/^\n+/, '');
    if (!field) continue;
    const raw = /^:(\d+) (\d+) [0-9a-f]+ [0-9a-f]+ ([A-Z])\d*$/.exec(field);
    const current = out.at(-1);
    if (raw && current) {
      const rawPath = fields[++i] ?? '';
      current.changes.push({ oldMode: raw[1]!, newMode: raw[2]!, status: raw[3]!, path: decode(rawPath), raw: rawPath });
      continue;
    }
    const header = /^([0-9a-f]{40,64})\t([0-9a-f ]*)\t([\s\S]*)$/.exec(field);
    if (!header) throw new Error(`git log in ${root}: unexpected output`);
    out.push({
      sha: header[1]!,
      parents: header[2]!.split(' ').filter(Boolean),
      author: decode(header[3]!) ?? header[3]!,
      changes: [],
    });
  }
  return out;
}

/** Every path in `commit`'s tree, as committed (null when the store has no commits). */
function treePaths(root: string, commit: string | null): string[] {
  if (!commit) return [];
  const r = run(root, ['ls-tree', '-r', '-z', '--name-only', '--full-tree', commit]);
  if (!r.ok) throw new Error(`git ls-tree failed in ${root}: ${r.stderr}`);
  return r.out.toString('latin1').split('\0').filter(Boolean).map((p) => decode(p) ?? p);
}

/**
 * Check every commit in `base..up` (every commit of `up` when base is null). Accepted: commits with one parent
 * (or a root commit), whose changes are all files added with mode 100644 at layout paths that are not already in
 * the store, whose folders and names never differ only in letter case from ones the store has. `harness-team.yaml` may only be added to a
 * store that has none. Anything else refuses the whole range, naming the first bad commit and its author.
 */
export function validateIncoming(root: string, base: string | null, up: string): Verdict {
  const commits = incomingCommits(root, base, up);
  const known = new Set(treePaths(root, base));
  const folderCase = new Map<string, string>();
  for (const file of known) for (const f of [...folders(file), file]) folderCase.set(f.toLowerCase(), f);
  const streams = new Set<string>();
  for (const file of known) {
    const place = classifyPath(file);
    if (place) streams.add(place.stream);
  }

  for (const c of commits) {
    const refuse = (why: string): Verdict => ({
      ok: false,
      detail: `refused incoming commit ${c.sha.slice(0, 12)} by ${safeShow(c.author)}: ${why}. Nothing was applied; remove it from the team remote to sync again`,
    });
    if (c.parents.length > 1) return refuse('it is a merge commit');
    if (c.parents.length === 0 && base !== null) return refuse('it starts a new history');
    for (const ch of c.changes) {
      const shown = safeShow(ch.path ?? ch.raw);
      if (ch.path === null) return refuse(`a path is not UTF-8 (${shown})`);
      const file = ch.path;
      if (ch.status !== 'A') return refuse(ch.status === 'D' ? `it deletes ${shown}` : `it changes ${shown}`);
      if (file.split('/').some((seg) => GIT_META.test(seg))) return refuse(`it adds git metadata ${shown}`);
      if (ch.newMode !== '100644') {
        const kind = ch.newMode === '120000' ? 'a symbolic link' : ch.newMode === '160000' ? 'a submodule' : `a file with mode ${ch.newMode}`;
        return refuse(`it adds ${kind} at ${shown}`);
      }
      if (known.has(file)) return refuse(`it adds ${shown}, which the store already has`);
      if (file === TEAM_FILE) {
        if (base !== null) return refuse(`it adds ${TEAM_FILE} to a store that has one`);
      } else {
        const place = classifyPath(file);
        if (!place) return refuse(`${shown} is not where the team store keeps events or docs`);
        const outer = enclosingStream(place.ns, streams);
        if (outer) return refuse(`${shown} is inside the stream ${safeShow(outer)}, not a stream of its own`);
        streams.add(place.stream);
      }
      for (const f of [...folders(file), file]) {
        const seen = folderCase.get(f.toLowerCase());
        if (seen !== undefined && seen !== f) return refuse(`${safeShow(f)} differs only in letter case from ${safeShow(seen)}, which the store has`);
        folderCase.set(f.toLowerCase(), f);
      }
      known.add(file);
    }
  }
  return { ok: true, commits: commits.length };
}
