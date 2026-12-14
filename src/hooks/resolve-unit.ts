import { currentBranch } from '../git/exec.js';
import { unitFromBranch } from '../store/ids.js';
import type { UnitState } from '../store/state.js';
import type { LoadedConfig } from '../config/load.js';
import { listUnitIds, loadUnit, toolNamespace } from '../store/units.js';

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
export function resolveUnitRecord(cwd: string, vault: string, env: NodeJS.ProcessEnv = process.env, config?: LoadedConfig): ResolvedUnit | null {
  const branch = currentBranch(cwd);
  if (!branch) return null;
  try {
    const ns = toolNamespace({ cwd, env, config });
    const known = listUnitIds(vault, ns);
    const id = unitFromBranch(branch, known);
    if (!id || !known.includes(id)) return null;
    const unit = loadUnit({ cwd, vault, env }, id, { materialize: false, ns });
    return unit ? { id, dir: unit.dir, state: unit.state } : null;
  } catch {
    return null;
  }
}

/** The unit state implied by the current branch, or null (guards stay silent). */
export function resolveUnit(cwd: string, vault: string, env: NodeJS.ProcessEnv = process.env, config?: LoadedConfig): UnitState | null {
  return resolveUnitRecord(cwd, vault, env, config)?.state ?? null;
}
