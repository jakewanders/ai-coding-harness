import { parseHostPayload, renderContext, renderDecision, type Decision } from './adapter.js';
import { runPreBash, runStop } from './guards.js';
import { runSessionStart } from './session-start.js';

/** Entry called by hooks/guard.mjs: guard name plus the host payload (already parsed). */
export async function runHook(guard: string, payload: unknown): Promise<Decision> {
  const parsed = parseHostPayload(JSON.stringify(payload ?? {}), guard);
  const deps = { env: process.env, now: () => new Date() };
  if (parsed.event === 'session-start') {
    const { summary } = await runSessionStart(parsed, deps);
    return renderContext('SessionStart', summary);
  }
  if (parsed.event === 'stop') {
    const { message } = await runStop(parsed, deps);
    return renderDecision(false, message ? `harness: ${message}` : '');
  }
  const r = await runPreBash(parsed, deps);
  return renderDecision(r.block, r.messages.join('\n'));
}

export { parseHostPayload, renderContext, renderDecision } from './adapter.js';
export { runPreBash, runStop } from './guards.js';
export { runSessionStart } from './session-start.js';
