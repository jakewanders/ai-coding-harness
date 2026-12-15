import type { ModeDef } from '../modes.js';
import { nextStageFor } from '../registry/stages.js';
import type { Report, ReviewVerdict, StageName, UnitState } from '../store/state.js';
import { MAX_BUILD_FAILURES, MAX_OTHER_FAILURES, MAX_REVIEW_CYCLES } from './limits.js';
import { unanswered } from './questions.js';

export type Decision = 'proceed' | 'retry' | 'blocked' | 'done';

export interface Route {
  next: StageName | null;
  decision: Decision;
  verdict?: ReviewVerdict;
  questions: string[];
}

export { MAX_BUILD_FAILURES, MAX_OTHER_FAILURES, MAX_REVIEW_CYCLES };

function reportsFor(state: UnitState, stage: StageName): Report[] {
  return (state.reports?.[stage] ?? []).filter((r) => r.cycle === state.cycle);
}

/**
 * Decide what the conductor does next from the unit's reports for the
 * current stage and cycle. Pure: never mutates the state. A review verdict
 * other than ship sends the unit back to build (retry) while cycle < 4. A blocked
 * report whose questions are all answered dispatches the same stage again (R44).
 */
export function routeNext(state: UnitState, mode: ModeDef, browserUi = false): Route {
  const stage = state.stage;
  const reports = reportsFor(state, stage);
  const latest = reports.at(-1);
  const opts = { skip: mode.skip_stages, browserUi };

  if (!latest) return { next: stage, decision: 'proceed', questions: [] };

  if (latest.outcome === 'blocked') {
    if (!latest.questions.length) return { next: stage, decision: 'blocked', questions: [`${stage} reported blocked: ${latest.summary}`] };
    const open = unanswered(latest);
    return { next: stage, decision: open.length ? 'blocked' : 'proceed', questions: open };
  }

  if (latest.outcome === 'failed') {
    const failures = reports.filter((r) => r.outcome === 'failed').length;
    const cap = stage === 'build' ? MAX_BUILD_FAILURES : MAX_OTHER_FAILURES;
    if (failures <= cap) return { next: stage, decision: 'retry', questions: [] };
    return { next: stage, decision: 'blocked', questions: [`${stage} failed ${failures} times; last: ${latest.summary}`] };
  }

  if (stage === 'wrap_up') return { next: null, decision: 'done', questions: [] };

  if (stage === 'review') {
    const verdict = latest.verdict ?? state.reviews?.[state.cycle];
    if (!verdict) return { next: stage, decision: 'blocked', questions: ['review finished without a verdict; synthesize the review columns and report again'] };
    if (verdict !== 'ship') {
      if (state.cycle < MAX_REVIEW_CYCLES) return { next: 'build', decision: 'retry', verdict, questions: [] };
      return { next: stage, decision: 'blocked', verdict, questions: [`review verdict is ${verdict} after ${state.cycle} cycles; a human should decide how to proceed`] };
    }
    return { next: nextStageFor('review', opts) ?? 'pr', decision: 'proceed', verdict, questions: [] };
  }

  const next = nextStageFor(stage, opts);
  if (!next) return { next: null, decision: 'done', questions: [] };
  return { next, decision: 'proceed', questions: [] };
}
