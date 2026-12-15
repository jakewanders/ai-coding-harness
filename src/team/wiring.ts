import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULTS } from '../config/defaults.js';
import type { HarnessConfig } from '../config/schema.js';
import { git } from '../git/exec.js';
import { lockHeld } from '../store/lock.js';
import { storeEnv } from '../store/repo.js';
import {
  FETCH_THROTTLE_MS, PUSH_LOCK_STALE_MS, dirtyFile, fetchThrottled, kickBackgroundSync, lastFetchAt, onRemote, pendingCount, pushLockFile,
  pushWithRetry, runSyncLoop, startSyncProcess, type FetchResult,
} from './sync.js';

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
  config: { config: HarnessConfig };
  syncMode?: SyncMode;
  /** How long a claim's push waits for a push already running on this machine; tests shorten it. */
  syncLockWaitMs?: number;
}

const modeOf = (ctx: SyncContext): SyncMode => ctx.syncMode ?? 'background';

/** The `team sync` entry point next to this build: dist/cli.js when running from dist. */
export function syncCliPath(): string {
  return fileURLToPath(new URL('../cli.js', import.meta.url));
}

/**
 * Whether the store has a team remote: git's own answer for `remote.origin.url`, includes and all. One local git
 * call, never the network. Nothing that is not a git repository has one.
 */
export function hasOrigin(root: string): boolean {
  if (!fs.existsSync(path.join(root, '.git'))) return false;
  const r = git(['config', '--get', 'remote.origin.url'], root, storeEnv());
  return r.ok && r.stdout.trim() !== '';
}

/**
 * Whether the claim with event id `claimId` on unit `id` is still only on this machine (tentative): the store has
 * a team remote, and the last upstream it accepted lacks the claim's event file (R80). Local git only.
 */
export function claimUnpushed(ctx: SyncContext, ns: string, id: string, claimId: string): boolean {
  if (!hasOrigin(ctx.vault)) return false;
  return !onRemote(ctx.vault, path.posix.join(ns, 'units', id, 'events', `${claimId}.json`));
}

/**
 * After a local commit: ask for a push. Background starts (or wakes) the detached sync and returns at once. Any
 * failure is swallowed: the commit is safe locally, counted as pending, and the next write, hook or timer retries.
 */
export function syncAfterWrite(ctx: SyncContext): void {
  const mode = modeOf(ctx);
  if (mode === 'off' || !hasOrigin(ctx.vault)) return;
  try {
    if (mode === 'inline') {
      runSyncLoop(ctx.vault);
      return;
    }
    const cli = syncCliPath();
    if (fs.existsSync(cli)) kickBackgroundSync(ctx.vault, cli);
  } catch {
    // as above
  }
}

/**
 * Fetch before a decision that needs fresh data: forced for start and claim, throttled for advance and check. A
 * failed fetch is not an error: the decision is made on the local clone, and a claim made then stays tentative
 * until its push lands. Null when nothing was tried (solo, or sync off).
 */
export function fetchBefore(ctx: SyncContext, force = false): FetchResult | null {
  if (modeOf(ctx) === 'off' || !hasOrigin(ctx.vault)) return null;
  try {
    return fetchThrottled(ctx.vault, { force });
  } catch {
    return null;
  }
}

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
export function pushClaim(ctx: SyncContext): ClaimSync {
  const team = Boolean(ctx.config.config.team?.remote);
  const solo = (): ClaimSync => team
    ? { state: 'not_joined', tentative: true, detail: 'a team remote is configured, but this machine has not joined the team store' }
    : { state: 'solo', tentative: false, detail: 'solo' };
  if (!hasOrigin(ctx.vault)) return solo();
  if (modeOf(ctx) === 'off') return { state: 'off', tentative: true, detail: 'sync is off' };
  const p = pushWithRetry(ctx.vault, ctx.syncLockWaitMs === undefined ? {} : { lockWaitMs: ctx.syncLockWaitMs });
  if (p.ok && p.detail === 'solo') return solo();
  // `up to date`: nothing of ours is missing from the remote, so a push already running took it there.
  if (p.ok && (p.pushed || p.detail === 'up to date')) return { state: 'confirmed', tentative: false, detail: p.detail };
  // ok but not pushed is a push still running on this machine: the claim is not visible yet (Task 14 R77).
  return { state: p.ok ? 'pending' : 'offline', tentative: true, detail: p.detail };
}

/** The user-facing line for a tentative claim; none for a confirmed or solo one. */
export function tentativeLines(sync: ClaimSync): string[] {
  if (!sync.tentative) return [];
  if (sync.state === 'not_joined') {
    return ["Claimed offline. The team store is not joined on this machine, so others can't see this claim until it is."];
  }
  if (sync.state === 'pending') {
    // Online, but queued behind a push already running on this machine (R77): that push takes it there.
    return ['Claim saved; it will sync shortly. Another sync on this machine is pushing it now.'];
  }
  return ["Claimed offline. Others can't see this claim until it syncs."];
}

/** The server's poll interval: `team.poll_seconds`, else the built-in default. */
export function pollMs(config: HarnessConfig): number {
  return (config.team?.poll_seconds ?? DEFAULTS.team!.poll_seconds!) * 1000;
}

export type TickResult = 'solo' | 'busy' | 'throttled' | 'started';

/**
 * One tick of the server's periodic sync. Runs only local git (never the network) and at most starts a detached
 * `team sync`, so the server's event loop never waits on a remote. The started run fetches (throttled) and pushes
 * whatever is pending, even after an offline failure cleared the dirty flag, because a run is itself a request.
 * Skipped while a push runs on this machine. A pending push or a set dirty flag always starts a run (M2); with
 * nothing to push, a fetch tried within the throttle window skips the tick.
 */
export function periodicTick(root: string, cliPath: string, now: Date = new Date()): TickResult {
  if (!hasOrigin(root)) return 'solo';
  if (lockHeld(pushLockFile(root), PUSH_LOCK_STALE_MS)) return 'busy';
  if (fs.existsSync(dirtyFile(root)) || pendingCount(root) > 0) {
    startSyncProcess(root, cliPath);
    return 'started';
  }
  const last = lastFetchAt(root);
  const age = last === null ? Infinity : now.getTime() - last;
  if (age >= 0 && age < FETCH_THROTTLE_MS) return 'throttled';
  startSyncProcess(root, cliPath);
  return 'started';
}

/** Start the server's periodic sync. The timer never keeps the process alive. */
export function startPeriodicSync(ctx: SyncContext): NodeJS.Timeout {
  const cli = syncCliPath();
  const timer = setInterval(() => {
    try {
      if (fs.existsSync(cli)) periodicTick(ctx.vault, cli);
    } catch {
      // the next tick tries again
    }
  }, pollMs(ctx.config.config));
  timer.unref();
  return timer;
}
