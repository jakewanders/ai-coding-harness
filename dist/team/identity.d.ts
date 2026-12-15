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
export declare function agentId(env: NodeJS.ProcessEnv, opts?: AgentOptions): string;
/** Resolve the acting person: email from HARNESS_IDENTITY or git, name from git or the email's local part. */
export declare function resolveActor(cwd: string, env: NodeJS.ProcessEnv, opts?: AgentOptions): Actor;
