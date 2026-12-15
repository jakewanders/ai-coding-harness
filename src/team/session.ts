import fs from 'node:fs';
import path from 'node:path';
import { localRoot } from '../store/paths.js';

/**
 * The session id handoff (§5 D7). The SessionStart hook gets the Claude Code session id in its payload; the MCP
 * server does not (its CLAUDE_CODE_SESSION_ID is frozen at launch and wrong after /clear). Both are children of the
 * same Claude Code process, so the hook writes `<localRoot>/sessions/<pid>.json` keyed by that pid, and the server
 * reads it by its own parent pid on every call. SessionStart fires again on /clear with the new id.
 */

/** A session id as Claude Code makes them (a uuid), and nothing that could leave the sessions folder. */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
/** Highest pid any supported OS hands out (Linux pid_max is at most 2^22). */
const MAX_PID = 2 ** 22;

export function isSessionId(id: unknown): id is string {
  return typeof id === 'string' && SESSION_ID.test(id);
}

function isPid(pid: number): boolean {
  return Number.isInteger(pid) && pid > 1 && pid <= MAX_PID;
}

/** Where the session files live. Not created. */
export function sessionsDir(env: NodeJS.ProcessEnv): string {
  return path.join(localRoot(env), 'sessions');
}

/**
 * The Claude Code process a hook runs under: CLAUDE_PID when it is a valid pid (hooks get it; the server does not),
 * else the parent pid, which is Claude Code when the hook command's shell execs node.
 */
export function hookParentPid(env: NodeJS.ProcessEnv): number {
  const raw = env.CLAUDE_PID?.trim() ?? '';
  const pid = /^\d+$/.test(raw) ? Number(raw) : NaN;
  return isPid(pid) ? pid : process.ppid;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

/** Remove the files of Claude Code processes that have exited, so a reused pid never inherits an old id. */
function prune(dir: string, keep: number): void {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const m = /^(\d+)\.json$/.exec(name);
    if (!m) continue;
    const pid = Number(m[1]);
    if (pid !== keep && isPid(pid) && !alive(pid)) fs.rmSync(path.join(dir, name), { force: true });
  }
}

/** Record the session id for the Claude Code process `ppid`, atomically. Throws on a bad pid or id, before any write. */
export function writeSessionId(env: NodeJS.ProcessEnv, ppid: number, sessionId: string): void {
  if (!isPid(ppid)) throw new Error(`invalid pid: ${String(ppid)}`);
  if (!isSessionId(sessionId)) throw new Error('invalid session id');
  const dir = sessionsDir(env);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${ppid}.json`);
  const tmp = `${file}.${process.pid}.tmp`;
  const body = JSON.stringify({ session_id: sessionId, at: new Date().toISOString() }) + '\n';
  try {
    // `wx` never follows anything planted at the temp name: whatever is there is removed (the link itself, never
    // its target) and the file is created anew.
    try {
      fs.writeFileSync(tmp, body, { flag: 'wx' });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      fs.rmSync(tmp, { force: true });
      fs.writeFileSync(tmp, body, { flag: 'wx' });
    }
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  prune(dir, ppid);
}

/** The session id the SessionStart hook recorded for `ppid` (by default this process's parent), or null. */
export function readSessionId(env: NodeJS.ProcessEnv, ppid: number = process.ppid): string | null {
  if (!isPid(ppid)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(sessionsDir(env), `${ppid}.json`), 'utf8')) as { session_id?: unknown };
    return isSessionId(raw.session_id) ? raw.session_id : null;
  } catch {
    return null;
  }
}
