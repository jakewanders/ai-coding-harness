import { parseHostPayload, renderAsk, renderContext, renderDecision, type Decision } from './adapter.js';
import { runPreBash, runPreEdit, runPreUnit, runStop, type GuardDeps } from './guards.js';
import { runSessionStart } from './session-start.js';

/** Entry called by hooks/guard.mjs: guard name plus the host payload (already parsed). `deps` is for tests. */
export async function runHook(guard: string, payload: unknown, deps: GuardDeps = { env: process.env, now: () => new Date() }): Promise<Decision> {
  const parsed = parseHostPayload(JSON.stringify(payload ?? {}), guard);
  if (parsed.event === 'session-start') {
    const { summary } = await runSessionStart(parsed, deps);
    return renderContext('SessionStart', summary);
  }
  if (parsed.event === 'stop') {
    const { message } = await runStop(parsed, deps);
    return renderDecision(false, message ? `harness: ${message}` : '');
  }
  if (parsed.event === 'pre-edit' || parsed.event === 'pre-unit') {
    const { ask } = parsed.event === 'pre-edit' ? await runPreEdit(parsed, deps) : await runPreUnit(parsed, deps);
    return ask ? renderAsk(ask) : renderDecision(false, '');
  }
  const r = await runPreBash(parsed, deps);
  // A block wins over ask; an ask still shows the other guards' warnings.
  if (!r.block && r.ask) return renderAsk([r.ask, ...r.messages].join('\n'));
  return renderDecision(r.block, r.messages.join('\n'));
}

export { parseHostPayload, renderAsk, renderContext, renderDecision } from './adapter.js';
export { shouldAsk, type AskFacts, type AskTrigger } from './ask.js';
export { runPreBash, runPreEdit, runPreUnit, runStop } from './guards.js';
export { runSessionStart } from './session-start.js';
