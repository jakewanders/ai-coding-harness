export declare function isSessionId(id: unknown): id is string;
/** Where the session files live. Not created. */
export declare function sessionsDir(env: NodeJS.ProcessEnv): string;
/**
 * The Claude Code process a hook runs under: CLAUDE_PID when it is a valid pid (hooks get it; the server does not),
 * else the parent pid, which is Claude Code when the hook command's shell execs node.
 */
export declare function hookParentPid(env: NodeJS.ProcessEnv): number;
/** Record the session id for the Claude Code process `ppid`, atomically. Throws on a bad pid or id, before any write. */
export declare function writeSessionId(env: NodeJS.ProcessEnv, ppid: number, sessionId: string): void;
/** The session id the SessionStart hook recorded for `ppid` (by default this process's parent), or null. */
export declare function readSessionId(env: NodeJS.ProcessEnv, ppid?: number): string | null;
