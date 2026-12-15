import type { HarnessConfig } from '../config/schema.js';
import { type FetchResult } from './sync.js';
/**
 * Where sync meets the tools and the server (§7.3). Ordinary writes start a background push; claims push in the
 * foreground and are tentative until the remote has them; reads that decide something fetch first; the MCP server
 * starts a sync process on a timer. A solo store does none of this, and none of it can fail a committed write.
 */
/**
 * How a write syncs. `background` (the default) starts a detached `team sync`; `inline` runs the same loop in this
 * process before returning (tests); `off` touches no network at all.
 */
export type SyncMode = 'inline' | 'background' | 'off';
/** What the tools need from their context to sync. */
export interface SyncContext {
    vault: string;
    config: {
        config: HarnessConfig;
    };
    syncMode?: SyncMode;
    /** How long a claim's push waits for a push already running on this machine; tests shorten it. */
    syncLockWaitMs?: number;
}
/** The `team sync` entry point next to this build: dist/cli.js when running from dist. */
export declare function syncCliPath(): string;
/**
 * Whether the store has a team remote: git's own answer for `remote.origin.url`, includes and all. One local git
 * call, never the network. Nothing that is not a git repository has one.
 */
export declare function hasOrigin(root: string): boolean;
/**
 * Whether the claim with event id `claimId` on unit `id` is still only on this machine (tentative): the store has
 * a team remote, and the last upstream it accepted lacks the claim's event file (R80). Local git only.
 */
export declare function claimUnpushed(ctx: SyncContext, ns: string, id: string, claimId: string): boolean;
/**
 * After a local commit: ask for a push. Background starts (or wakes) the detached sync and returns at once. Any
 * failure is swallowed: the commit is safe locally, counted as pending, and the next write, hook or timer retries.
 */
export declare function syncAfterWrite(ctx: SyncContext): void;
/**
 * Fetch before a decision that needs fresh data: forced for start and claim, throttled for advance and check. A
 * failed fetch is not an error: the decision is made on the local clone, and a claim made then stays tentative
 * until its push lands. Null when nothing was tried (solo, or sync off).
 */
export declare function fetchBefore(ctx: SyncContext, force?: boolean): FetchResult | null;
/**
 * Where a claim stands after its foreground push. `confirmed`: the remote has it (replay decides whether it won).
 * `solo`: there is no team. Anything else is tentative: offline or refused, left to a push already running on this
 * machine (`pending`), a team remote configured but not joined here, or sync off.
 */
export type ClaimSyncState = 'confirmed' | 'solo' | 'offline' | 'pending' | 'not_joined' | 'off';
export interface ClaimSync {
    state: ClaimSyncState;
    tentative: boolean;
    /** The sync detail, already scrubbed of credentials and control characters. */
    detail: string;
}
/** Push a claim in the foreground and say whether others can see it now (§7.3 step 4, §7.4). */
export declare function pushClaim(ctx: SyncContext): ClaimSync;
/** The user-facing line for a tentative claim; none for a confirmed or solo one. */
export declare function tentativeLines(sync: ClaimSync): string[];
/** The server's poll interval: `team.poll_seconds`, else the built-in default. */
export declare function pollMs(config: HarnessConfig): number;
export type TickResult = 'solo' | 'busy' | 'throttled' | 'started';
/**
 * One tick of the server's periodic sync. Runs only local git (never the network) and at most starts a detached
 * `team sync`, so the server's event loop never waits on a remote. The started run fetches (throttled) and pushes
 * whatever is pending, even after an offline failure cleared the dirty flag, because a run is itself a request.
 * Skipped while a push runs on this machine. A pending push or a set dirty flag always starts a run (M2); with
 * nothing to push, a fetch tried within the throttle window skips the tick.
 */
export declare function periodicTick(root: string, cliPath: string, now?: Date): TickResult;
/** Start the server's periodic sync. The timer never keeps the process alive. */
export declare function startPeriodicSync(ctx: SyncContext): NodeJS.Timeout;
