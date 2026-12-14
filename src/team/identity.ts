import { createHash } from 'node:crypto';
import os from 'node:os';
import { git } from '../git/exec.js';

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

/** The agent id: the Claude Code session id, else the parent pid. Task 16 replaces this. */
export function agentId(env: NodeJS.ProcessEnv): string {
  return env.HARNESS_SESSION_ID ?? `pid-${process.ppid}`;
}

function gitConfig(key: string, cwd: string, env: NodeJS.ProcessEnv): string {
  const r = git(['config', key], cwd, env);
  return r.ok ? r.stdout.trim() : '';
}

/** Resolve the acting person: email from HARNESS_IDENTITY or git, name from git or the email's local part. */
export function resolveActor(cwd: string, env: NodeJS.ProcessEnv): Actor {
  const email = env.HARNESS_IDENTITY?.trim() || gitConfig('user.email', cwd, env);
  if (!email) {
    throw new IdentityError(
      'No identity found. Set your email with `git config --global user.email you@example.com` (or set HARNESS_IDENTITY).',
    );
  }
  const name = gitConfig('user.name', cwd, env) || email.split('@')[0]!;
  const machine = createHash('sha256').update(os.hostname()).digest('hex').slice(0, 8);
  return { email, name, agent: agentId(env), machine };
}
