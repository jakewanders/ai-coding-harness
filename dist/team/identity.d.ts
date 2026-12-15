/** Who did something: stamped on every team event. */
export interface Actor {
    email: string;
    name: string;
    agent: string;
    machine: string;
}
/** Raised when no identity can be resolved; the message names the fix. */
export declare class IdentityError extends Error {
    constructor(message: string);
}
/**
 * The agent id: HARNESS_SESSION_ID when set and not blank; else the session id a hook got in its payload; else the
 * one the SessionStart hook recorded for this process's parent (re-read on every call, so /clear takes effect);
 * else the parent pid.
 */
export declare function agentId(env: NodeJS.ProcessEnv, opts?: {
    sessionId?: string;
}): string;
/** Resolve the acting person: email from HARNESS_IDENTITY or git, name from git or the email's local part. */
export declare function resolveActor(cwd: string, env: NodeJS.ProcessEnv, opts?: {
    sessionId?: string;
}): Actor;
