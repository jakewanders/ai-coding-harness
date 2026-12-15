import { isSessionId } from '../team/session.js';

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
export function parseHostPayload(json: string, guardHint?: string): HookPayload {
  let raw: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(json || '{}');
    if (typeof parsed === 'object' && parsed !== null) raw = parsed as Record<string, unknown>;
  } catch {
    raw = {};
  }
  const cwd = typeof raw.cwd === 'string' && raw.cwd ? raw.cwd : process.cwd();
  const eventName = String(raw.hook_event_name ?? '');
  // Every hook gets the session id; hooks act as that agent, as the server does (HARNESS_SESSION_ID still wins).
  const session = isSessionId(raw.session_id) ? { sessionId: raw.session_id } : {};
  // Only the session_start guard (or an unnamed one) starts a session: a pre-bash run never skips its guards.
  if (guardHint === 'session_start' || (guardHint === undefined && eventName === 'SessionStart')) return { event: 'session-start', cwd, ...session };
  const isStop = eventName === 'Stop' || guardHint === 'stop_status' || guardHint === 'stop';
  if (isStop) return { event: 'stop', cwd, ...session };
  const input = typeof raw.tool_input === 'object' && raw.tool_input !== null && !Array.isArray(raw.tool_input)
    ? raw.tool_input as Record<string, unknown>
    : undefined;
  if (guardHint === 'pre-edit') {
    const file = input && typeof input.file_path === 'string' && input.file_path ? { filePath: input.file_path } : {};
    return { event: 'pre-edit', cwd, ...session, ...file };
  }
  if (guardHint === 'pre-unit') return { event: 'pre-unit', cwd, ...session, toolInput: input ?? {} };
  const command = input && typeof input.command === 'string' ? input.command : undefined;
  return command === undefined ? { event: 'pre-bash', cwd, ...session } : { event: 'pre-bash', command, cwd, ...session };
}

export interface Decision {
  exit: number;
  stdout: string;
  stderr: string;
}

/** Block: deny decision on stdout, reason on stderr, exit 2. Pass: optional system message, exit 0. */
export function renderDecision(block: boolean, message: string): Decision {
  if (block) {
    return { exit: 2, stdout: JSON.stringify({ decision: 'block', reason: message }) + '\n', stderr: `BLOCKED by harness: ${message}\n` };
  }
  if (!message) return { exit: 0, stdout: '', stderr: '' };
  return { exit: 0, stdout: JSON.stringify({ systemMessage: message }) + '\n', stderr: '' };
}

/** Text for the model at an event that takes it (SessionStart): hookSpecificOutput.additionalContext, exit 0. Nothing when empty. */
export function renderContext(hookEventName: 'SessionStart', text: string): Decision {
  if (!text) return { exit: 0, stdout: '', stderr: '' };
  return { exit: 0, stdout: JSON.stringify({ hookSpecificOutput: { hookEventName, additionalContext: text } }) + '\n', stderr: '' };
}

/** Ask the person before the tool runs: Claude Code's `ask` permission decision with the reason shown to them, exit 0. */
export function renderAsk(reason: string): Decision {
  const out = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: reason } };
  return { exit: 0, stdout: JSON.stringify(out) + '\n', stderr: '' };
}
