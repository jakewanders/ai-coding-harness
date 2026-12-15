import type { ModeDef } from '../modes.js';
import type { ReviewVerdict, StageName, UnitState } from '../store/state.js';
import { MAX_BUILD_FAILURES, MAX_OTHER_FAILURES, MAX_REVIEW_CYCLES } from './limits.js';
export type Decision = 'proceed' | 'retry' | 'blocked' | 'done';
export interface Route {
    next: StageName | null;
    decision: Decision;
    verdict?: ReviewVerdict;
    questions: string[];
}
export { MAX_BUILD_FAILURES, MAX_OTHER_FAILURES, MAX_REVIEW_CYCLES };
/**
 * Decide what the conductor does next from the unit's reports for the
 * current stage and cycle. Pure: never mutates the state. A review verdict
 * other than ship sends the unit back to build (retry) while cycle < 4. A blocked
 * report whose questions are all answered dispatches the same stage again (R44).
 */
export declare function routeNext(state: UnitState, mode: ModeDef, browserUi?: boolean): Route;
