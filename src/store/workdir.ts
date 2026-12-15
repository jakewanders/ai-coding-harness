import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isOwnDocFile } from './events.js';
import type { UnitState } from './state.js';

export { workdirFor, readLocal, writeLocal } from './local.js';

export const SHARED_DOCS: readonly string[] = ['source.md', 'requirement.md', 'related.md', 'plan.md', 'digest.md'];
const REVIEW_RE = /^reviews\/cycle-\d+\.json$/;
const MANIFEST = '.materialized.json';

export function isSharedDoc(name: string): boolean {
  return SHARED_DOCS.includes(name) || REVIEW_RE.test(name);
}

function isSymlink(p: string): boolean {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

/** True if `name` under workdir passes through a symlink (any component) or is not a regular file. */
function unsafeLocal(workdir: string, name: string): boolean {
  let cur = workdir;
  for (const seg of name.split('/')) {
    cur = path.join(cur, seg);
    if (isSymlink(cur)) return true;
  }
  return false;
}

function sha(content: string | Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function readManifest(workdir: string): Record<string, string> {
  try {
    return JSON.parse(fs.readFileSync(path.join(workdir, MANIFEST), 'utf8')) as Record<string, string>;
  } catch {
    return {};
  }
}

/** Write `file` only when its content differs, via a temp file and rename so readers never see a partial file. */
function writeIfChanged(file: string, content: string | Buffer): void {
  const bytes = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
  try {
    if (fs.readFileSync(file).equals(bytes)) return;
  } catch {
    // missing: write it
  }
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, bytes);
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

/** Merge `patch` into the manifest as it is on disk right now, and write it if that changes anything. */
function updateManifest(workdir: string, patch: Record<string, string>): void {
  const merged = { ...readManifest(workdir), ...patch };
  writeIfChanged(path.join(workdir, MANIFEST), JSON.stringify(merged, null, 2) + '\n');
}

/**
 * Copy the latest version of each shared doc into the workdir, never
 * overwriting a local edit that has not been captured. Also writes history.md.
 */
export function materialize(
  storeRoot: string,
  workdir: string,
  state: UnitState,
): { written: string[]; keptLocal: string[]; rejected: string[] } {
  fs.mkdirSync(workdir, { recursive: true });
  const manifest = readManifest(workdir);
  const patch: Record<string, string> = {};
  const written: string[] = [];
  const keptLocal: string[] = [];
  const rejected: string[] = [];
  for (const name of Object.keys(state.docs ?? {})) {
    if (!isSharedDoc(name)) continue;
    const found = ownDoc(storeRoot, state, name);
    if (found === 'missing') continue;
    if (found === 'refused') {
      rejected.push(name);
      continue;
    }
    const src = found.file;
    const dest = path.join(workdir, name);
    if (unsafeLocal(workdir, name)) {
      rejected.push(name);
      continue;
    }
    if (fs.existsSync(dest)) {
      const local = sha(fs.readFileSync(dest));
      if (local !== manifest[name]) {
        // Locally edited since last sync; keep it unless it already matches the store.
        if (local === sha(fs.readFileSync(src))) patch[name] = local;
        else keptLocal.push(name);
        continue;
      }
    }
    const content = fs.readFileSync(src);
    const hash = sha(content);
    if (manifest[name] === hash && fs.existsSync(dest)) continue; // already current
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    writeIfChanged(dest, content);
    patch[name] = hash;
    written.push(name);
  }
  if (Object.keys(patch).length) updateManifest(workdir, patch);
  const lines = (state.history ?? []).map((h) => `- ${h}\n`).join('');
  if (!isSymlink(path.join(workdir, 'history.md'))) writeIfChanged(path.join(workdir, 'history.md'), lines);
  return { written, keptLocal, rejected };
}

function sharedNamesIn(workdir: string): string[] {
  const regular = (n: string) => {
    if (unsafeLocal(workdir, n)) return false;
    try {
      return fs.lstatSync(path.join(workdir, n)).isFile();
    } catch {
      return false;
    }
  };
  const names = SHARED_DOCS.filter(regular);
  const rev = path.join(workdir, 'reviews');
  if (!isSymlink(rev) && fs.existsSync(rev)) {
    for (const f of fs.readdirSync(rev).sort()) {
      if (REVIEW_RE.test(`reviews/${f}`) && regular(`reviews/${f}`)) names.push(`reviews/${f}`);
    }
  }
  return names;
}

/** Shared docs in the workdir whose content differs from what was last materialized or captured. */
export function captureDocs(
  workdir: string,
): Array<{ name: string; content: string }> {
  const manifest = readManifest(workdir);
  const out: Array<{ name: string; content: string }> = [];
  for (const name of sharedNamesIn(workdir)) {
    const content = fs.readFileSync(path.join(workdir, name), 'utf8');
    if (sha(content) !== manifest[name]) out.push({ name, content });
  }
  return out;
}

/** Record that these docs were committed, so captureDocs stops returning them. */
export function markCaptured(workdir: string, docs: Array<{ name: string; content: string }>): void {
  if (docs.length === 0) return;
  // Re-read at write time and merge, so entries another writer added since our capture survive.
  updateManifest(workdir, Object.fromEntries(docs.map((d) => [d.name, sha(d.content)])));
}

/**
 * Of the changed `docs`, the ones that must not be captured (R41): the store's current version is neither the one
 * the change started from nor the same content. Without a known base any different stored version counts. A doc
 * the store has no version of is never stale.
 */
export function staleDocs(
  storeRoot: string,
  workdir: string,
  state: UnitState,
  docs: Array<{ name: string; content: string }>,
): string[] {
  const manifest = readManifest(workdir);
  return docs
    .filter(({ name, content }) => {
      const current = readPinned(storeRoot, state, name);
      return current !== null && sha(current) !== manifest[name] && current.toString('utf8') !== content;
    })
    .map((d) => d.name);
}

/**
 * Read-only: the store's current version of shared doc `name` for a unit, as
 * pinned by its doc.written events, or null when there is none or the pinned
 * file is outside the unit's own docs (R57), missing, reached through a symlink, or not a regular file. Writes nothing.
 */
export function readSharedDoc(storeRoot: string, state: UnitState, name: string): string | null {
  return readPinned(storeRoot, state, name)?.toString('utf8') ?? null;
}

/**
 * Like readSharedDoc, but reads at most the first `maxBytes` of the doc, with the same checks (R57, symlinks,
 * regular file). For callers that only need its start, so a huge doc costs no more than a small one.
 */
export function readSharedDocPrefix(storeRoot: string, state: UnitState, name: string, maxBytes: number): string | null {
  if (!isSharedDoc(name)) return null;
  const found = ownDoc(storeRoot, state, name);
  if (typeof found === 'string') return null;
  let fd: number | null = null;
  try {
    fd = fs.openSync(found.file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    const buf = Buffer.alloc(maxBytes);
    const n = fs.readSync(fd, buf, 0, maxBytes, 0);
    return buf.subarray(0, n).toString('utf8');
  } catch {
    return null;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

function readPinned(storeRoot: string, state: UnitState, name: string): Buffer | null {
  if (!isSharedDoc(name)) return null;
  const found = ownDoc(storeRoot, state, name);
  if (typeof found === 'string') return null;
  try {
    return fs.readFileSync(found.file);
  } catch {
    return null;
  }
}

/**
 * The store file of a unit's pinned doc `name`, checked as it is on disk (R57, fix round 1): its path must be the
 * unit's own (`<repo>/units/<id>/docs/<name>/<file>`), and no component of it under the store root may be a
 * symlink, so a committed link at a valid path can't reach the store's `.git` or another unit's docs. The final
 * component must be a regular file. `missing` when it is not there; `refused` for anything else wrong.
 */
function ownDoc(storeRoot: string, state: UnitState, name: string): { file: string } | 'missing' | 'refused' {
  const rel = state.docs?.[name];
  if (!rel) return 'missing';
  if (!isOwnDocFile(state.repo, state.id, name, rel)) return 'refused';
  let cur: string;
  try {
    cur = fs.realpathSync(storeRoot);
  } catch {
    return 'missing';
  }
  const parts = rel.split('/');
  for (const [i, seg] of parts.entries()) {
    cur = path.join(cur, seg);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(cur);
    } catch {
      return 'missing';
    }
    if (st.isSymbolicLink()) return 'refused';
    if (i === parts.length - 1 ? !st.isFile() : !st.isDirectory()) return 'refused';
  }
  return { file: cur };
}
