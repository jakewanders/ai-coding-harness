import type { UnitState } from '../store/state.js';
import type { LoadedConfig } from '../config/load.js';
import type { Actor } from '../team/identity.js';
export interface ResolvedUnit {
    id: string;
    dir: string;
    state: UnitState;
    /** The namespace the unit was found in. */
    ns: string;
}
/**
 * The unit implied by the checked-out branch in `cwd`, with its record, or
 * null. Read-only: replays the store without materializing docs, so hooks never
 * write files. Pass `config` so team mode (R15) resolves the same namespace the tools use, and `actor` when it is
 * already known (team mode needs the email; without it, it is resolved again).
 */
export declare function resolveUnitRecord(cwd: string, vault: string, env?: NodeJS.ProcessEnv, config?: LoadedConfig, actor?: Actor): ResolvedUnit | null;
