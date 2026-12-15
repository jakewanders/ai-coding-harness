import { createHash } from 'node:crypto';
import os from 'node:os';
import { git } from '../git/exec.js';
import { isSessionId, readSessionId } from './session.js';
/** Raised when no identity can be resolved; the message names the fix. */
export class IdentityError extends Error {
    constructor(message) {
        super(message);
        this.name = 'IdentityError';
    }
}
/**
 * The agent id: HARNESS_SESSION_ID when set and not blank; else the session id a hook got in its payload; else the
 * one the SessionStart hook recorded for the Claude Code process (re-read on every call, so /clear takes effect);
 * else that process's pid.
 */
export function agentId(env, opts = {}) {
    const fromEnv = env.HARNESS_SESSION_ID?.trim();
    if (fromEnv)
        return fromEnv;
    if (isSessionId(opts.sessionId))
        return opts.sessionId;
    const ppid = opts.ppid ?? process.ppid;
    return readSessionId(env, ppid) ?? `pid-${ppid}`;
}
function gitConfig(key, cwd, env) {
    const r = git(['config', key], cwd, env);
    return r.ok ? r.stdout.trim() : '';
}
/** Resolve the acting person: email from HARNESS_IDENTITY or git, name from git or the email's local part. */
export function resolveActor(cwd, env, opts = {}) {
    const email = env.HARNESS_IDENTITY?.trim() || gitConfig('user.email', cwd, env);
    if (!email) {
        throw new IdentityError('No identity found. Set your email with `git config --global user.email you@example.com` (or set HARNESS_IDENTITY).');
    }
    const name = gitConfig('user.name', cwd, env) || email.split('@')[0];
    const machine = createHash('sha256').update(os.hostname()).digest('hex').slice(0, 8);
    return { email, name, agent: agentId(env, opts), machine };
}
