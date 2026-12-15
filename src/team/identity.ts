import { createHash } from 'node:crypto';
import os from 'node:os';
import { git } from '../git/exec.js';
import { isSessionId, readSessionId } from './session.js';

/** Who did something: stamped on every team event. */
export interface Actor {
  email: string;
  name: string;
  agent: string;
  machine: string;
}

/** Raised when no identity can be resolved; the message names the fix. */
export class IdentityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IdentityError';
  }
}

/** Who is asking: a hook passes its payload's session id and the Claude Code pid it runs under (hookParentPid). */
export interface AgentOptions {
  sessionId?: string;
  /** The Claude Code process to look the session up by; defaults to this process's parent (the MCP server's case). */
  ppid?: number;
}

/**
 * The agent id: HARNESS_SESSION_ID when set and not blank; else the session id a hook got in its payload; else the
 * one the SessionStart hook recorded for the Claude Code process (re-read on every call, so /clear takes effect);
 * else that process's pid.
 */
export function agentId(env: NodeJS.ProcessEnv, opts: AgentOptions = {}): string {
  const fromEnv = env.HARNESS_SESSION_ID?.trim();
  if (fromEnv) return fromEnv;
  if (isSessionId(opts.sessionId)) return opts.sessionId;
  const ppid = opts.ppid ?? process.ppid;
  return readSessionId(env, ppid) ?? `pid-${ppid}`;
}

function gitConfig(key: string, cwd: string, env: NodeJS.ProcessEnv): string {
  const r = git(['config', key], cwd, env);
  return r.ok ? r.stdout.trim() : '';
}

/** Resolve the acting person: email from HARNESS_IDENTITY or git, name from git or the email's local part. */
export function resolveActor(cwd: string, env: NodeJS.ProcessEnv, opts: AgentOptions = {}): Actor {
  const email = env.HARNESS_IDENTITY?.trim() || gitConfig('user.email', cwd, env);
  if (!email) {
    throw new IdentityError(
      'No identity found. Set your email with `git config --global user.email you@example.com` (or set HARNESS_IDENTITY).',
    );
  }
  const name = gitConfig('user.name', cwd, env) || email.split('@')[0]!;
  const machine = createHash('sha256').update(os.hostname()).digest('hex').slice(0, 8);
  return { email, name, agent: agentId(env, opts), machine };
}
