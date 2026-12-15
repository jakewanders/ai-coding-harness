export type HookEvent = 'pre-bash' | 'pre-edit' | 'pre-unit' | 'stop' | 'session-start';
export interface HookPayload {
    event: HookEvent;
    command?: string;
    cwd: string;
    /** The Claude Code session id from the payload, when it is a valid one. */
    sessionId?: string;
    /** pre-edit: the file the Edit, Write or MultiEdit call changes. */
    filePath?: string;
    /** pre-unit: the unit tool call's input, as the host sent it. */
    toolInput?: Record<string, unknown>;
}
/** Normalize the host's hook stdin JSON; unknown shapes become a pre-bash payload with no command. */
export declare function parseHostPayload(json: string, guardHint?: string): HookPayload;
export interface Decision {
    exit: number;
    stdout: string;
    stderr: string;
}
/** Block: deny decision on stdout, reason on stderr, exit 2. Pass: optional system message, exit 0. */
export declare function renderDecision(block: boolean, message: string): Decision;
/** Text for the model at an event that takes it (SessionStart): hookSpecificOutput.additionalContext, exit 0. Nothing when empty. */
export declare function renderContext(hookEventName: 'SessionStart', text: string): Decision;
/** Ask the person before the tool runs: Claude Code's `ask` permission decision with the reason shown to them, exit 0. */
export declare function renderAsk(reason: string): Decision;
