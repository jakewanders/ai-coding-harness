import type { UnitState } from '../store/state.js';
export interface ResolvedUnit {
    id: string;
    dir: string;
    state: UnitState;
}
/**
 * The unit implied by the checked-out branch in `cwd`, with its record, or
 * null. Read-only: replays the store without materializing docs, so hooks never
 * write files.
 */
export declare function resolveUnitRecord(cwd: string, vault: string, env?: NodeJS.ProcessEnv): ResolvedUnit | null;
/** The unit state implied by the current branch, or null (guards stay silent). */
export declare function resolveUnit(cwd: string, vault: string, env?: NodeJS.ProcessEnv): UnitState | null;
