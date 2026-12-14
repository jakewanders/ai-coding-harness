import type { UnitState } from '../store/state.js';
import type { LoadedConfig } from '../config/load.js';
export interface ResolvedUnit {
    id: string;
    dir: string;
    state: UnitState;
}
/**
 * The unit implied by the checked-out branch in `cwd`, with its record, or
 * null. Read-only: replays the store without materializing docs, so hooks never
 * write files. Pass `config` so team mode (R15) resolves the same namespace the tools use.
 */
export declare function resolveUnitRecord(cwd: string, vault: string, env?: NodeJS.ProcessEnv, config?: LoadedConfig): ResolvedUnit | null;
/** The unit state implied by the current branch, or null (guards stay silent). */
export declare function resolveUnit(cwd: string, vault: string, env?: NodeJS.ProcessEnv, config?: LoadedConfig): UnitState | null;
