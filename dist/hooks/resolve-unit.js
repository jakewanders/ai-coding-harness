import { currentBranch } from '../git/exec.js';
import { unitFromBranch } from '../store/ids.js';
import { listUnitIds, loadUnit, toolNamespace } from '../store/units.js';
/**
 * The unit implied by the checked-out branch in `cwd`, with its record, or
 * null. Read-only: replays the store without materializing docs, so hooks never
 * write files. Pass `config` so team mode (R15) resolves the same namespace the tools use, and `actor` when it is
 * already known (team mode needs the email; without it, it is resolved again).
 */
export function resolveUnitRecord(cwd, vault, env = process.env, config, actor) {
    const branch = currentBranch(cwd);
    if (!branch)
        return null;
    try {
        const ns = toolNamespace({ cwd, env, config, ...(actor ? { actor } : {}) });
        const known = listUnitIds(vault, ns);
        const id = unitFromBranch(branch, known);
        if (!id || !known.includes(id))
            return null;
        const unit = loadUnit({ cwd, vault, env }, id, { materialize: false, ns });
        return unit ? { id, dir: unit.dir, state: unit.state, ns } : null;
    }
    catch {
        return null;
    }
}
