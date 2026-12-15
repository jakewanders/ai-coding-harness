import fs from 'node:fs';
import path from 'node:path';
import { defaultHome, expandHome, homeRelative, localRoot } from './paths.js';

export { localRoot };

/** Longest unit or ledger id, so an instruction can always carry the whole id. */
export const MAX_ID = 100;

/** Control, format, line and paragraph separator characters, and lone surrogates. */
export const UNSAFE_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/u;

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** The id rule, for a refusal. */
export const ID_RULE = `an id starts with a letter or digit, has only letters, digits, dots, underscores and hyphens (ASCII), and at most ${MAX_ID} characters`;

/**
 * A unit or ledger id (R46): ASCII, so it is the same bytes on every filesystem and valid in a doc path, an
 * instruction and a pathspec. Namespace segments are not ids; see isSafeNamespace.
 */
export function isSafeId(id: string): boolean {
  return id.length <= MAX_ID && ID_PATTERN.test(id);
}

/** A repo namespace usable as a relative path: non-empty `/`-separated segments, none `.`/`..`, no backslash or NUL. */
export function isSafeNamespace(ns: string): boolean {
  if (!ns || ns.includes('\0') || ns.includes('\\')) return false;
  return !ns.split('/').some((seg) => seg === '' || seg === '.' || seg === '..');
}

/** Path of a unit's local working directory, validated but not created. */
export function workdirPath(env: NodeJS.ProcessEnv, ns: string, id: string): string {
  const bad = (v: string) => new Error(`invalid workdir segment: ${JSON.stringify(v)}`);
  if (!isSafeId(id)) throw bad(id);
  if (!isSafeNamespace(ns)) throw bad(ns);
  return path.join(localRoot(env), ns, id);
}

/** Local working directory for a unit; creates reviews/, runs/ and drafts/. */
export function workdirFor(env: NodeJS.ProcessEnv, ns: string, id: string): string {
  const dir = workdirPath(env, ns, id);
  for (const sub of ['reviews', 'runs', 'drafts']) fs.mkdirSync(path.join(dir, sub), { recursive: true });
  return dir;
}

export interface LocalData {
  worktree: string | null;
}

/** Read local.json (worktree expanded to an absolute path). Missing file reads as null. */
export function readLocal(dir: string, env: NodeJS.ProcessEnv = process.env): LocalData {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, 'local.json'), 'utf8')) as { worktree?: unknown };
    const wt = typeof raw.worktree === 'string' ? raw.worktree : null;
    return { worktree: wt === null ? null : expandHome(wt, defaultHome(env)) };
  } catch {
    return { worktree: null };
  }
}

/** Write local.json with the worktree stored home-relative. */
export function writeLocal(dir: string, data: LocalData, env: NodeJS.ProcessEnv = process.env): void {
  fs.mkdirSync(dir, { recursive: true });
  const worktree = data.worktree === null ? null : homeRelative(data.worktree, defaultHome(env));
  fs.writeFileSync(path.join(dir, 'local.json'), JSON.stringify({ worktree }, null, 2) + '\n');
}
