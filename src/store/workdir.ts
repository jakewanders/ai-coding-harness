import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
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

function writeManifest(workdir: string, m: Record<string, string>): void {
  fs.writeFileSync(path.join(workdir, MANIFEST), JSON.stringify(m, null, 2) + '\n');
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
  const written: string[] = [];
  const keptLocal: string[] = [];
  const rejected: string[] = [];
  let realStore: string;
  try {
    realStore = fs.realpathSync(storeRoot);
  } catch {
    return { written, keptLocal, rejected };
  }
  for (const [name, rel] of Object.entries(state.docs ?? {})) {
    if (!isSharedDoc(name)) continue;
    let src: string;
    try {
      src = fs.realpathSync(path.join(storeRoot, rel));
    } catch {
      continue; // missing source
    }
    if (!src.startsWith(realStore + path.sep) || !fs.statSync(src).isFile()) {
      rejected.push(name);
      continue;
    }
    const dest = path.join(workdir, name);
    if (unsafeLocal(workdir, name)) {
      rejected.push(name);
      continue;
    }
    if (fs.existsSync(dest)) {
      const local = sha(fs.readFileSync(dest));
      if (local !== manifest[name]) {
        // Locally edited since last sync; keep it unless it already matches the store.
        if (local === sha(fs.readFileSync(src))) manifest[name] = local;
        else keptLocal.push(name);
        continue;
      }
    }
    const content = fs.readFileSync(src);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, content);
    manifest[name] = sha(content);
    written.push(name);
  }
  writeManifest(workdir, manifest);
  const lines = (state.history ?? []).map((h) => `- ${h}\n`).join('');
  if (!isSymlink(path.join(workdir, 'history.md'))) fs.writeFileSync(path.join(workdir, 'history.md'), lines);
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
  _storeRoot: string,
  workdir: string,
  _state: UnitState,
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
  const manifest = readManifest(workdir);
  for (const d of docs) manifest[d.name] = sha(d.content);
  writeManifest(workdir, manifest);
}
