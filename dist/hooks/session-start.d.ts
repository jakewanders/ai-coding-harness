import type { HookPayload } from './adapter.js';
import type { GuardDeps } from './guards.js';
/**
 * The SessionStart hook: record the session id for the MCP server (first, whatever else fails), fetch the team
 * store (throttled, bounded by the network timeout), then summarize the current repo for this person. Never creates
 * a store, never throws: outside a repo, with no identity, no store, a broken config or no network, the summary just
 * says less.
 */
export declare function runSessionStart(payload: HookPayload, deps: Pick<GuardDeps, 'env' | 'now'>): Promise<{
    summary: string;
}>;
