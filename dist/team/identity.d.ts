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
/** The agent id: the Claude Code session id, else the parent pid. Task 16 replaces this. */
export declare function agentId(env: NodeJS.ProcessEnv): string;
/** Resolve the acting person: email from HARNESS_IDENTITY or git, name from git or the email's local part. */
export declare function resolveActor(cwd: string, env: NodeJS.ProcessEnv): Actor;
