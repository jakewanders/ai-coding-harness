import type { ToolContext } from '../registry/tools.js';
import { type NamespaceContext } from '../store/unit-store.js';
import type { TeamView } from './check.js';
/**
 * Every unit in the namespace, replayed from the local clone of the team store, with the files each is expected
 * to touch (the `Files:` lines and backticked paths in its requirement and plan) and has touched (its commits).
 * Reads the store only: no network, no workdirs, nothing written. Units with no `unit.created` are left out.
 */
export declare function loadTeamView(ctx: NamespaceContext & Pick<ToolContext, 'vault'>, opts?: {
    ns?: string;
}): TeamView;
