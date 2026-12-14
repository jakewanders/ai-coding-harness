import fs from 'node:fs';
import path from 'node:path';
import { defaultHome, expandHome, homeRelative, localRoot } from './paths.js';

export { localRoot };

/** Local working directory for a unit; creates reviews/, runs/ and drafts/. */
export function workdirFor(env: NodeJS.ProcessEnv, ns: string, id: string): string {
  const dir = path.join(localRoot(env), ns, id);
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
