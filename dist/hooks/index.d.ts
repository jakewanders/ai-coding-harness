import { type Decision } from './adapter.js';
import { type GuardDeps } from './guards.js';
/** Entry called by hooks/guard.mjs: guard name plus the host payload (already parsed). `deps` is for tests. */
export declare function runHook(guard: string, payload: unknown, deps?: GuardDeps): Promise<Decision>;
export { parseHostPayload, renderAsk, renderContext, renderDecision } from './adapter.js';
export { shouldAsk, type AskFacts, type AskTrigger } from './ask.js';
export { runPreBash, runPreEdit, runPreUnit, runStop } from './guards.js';
export { runSessionStart } from './session-start.js';
