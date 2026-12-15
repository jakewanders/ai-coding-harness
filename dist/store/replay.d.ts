import { type HarnessEvent } from './events.js';
import type { LedgerEntry } from './ledger.js';
import { type UnitState } from './state.js';
export interface Skipped {
    id: string;
    reason: string;
}
export interface ReplayResult {
    state: UnitState | null;
    skipped: Skipped[];
}
/**
 * Rebuild a unit's state from its events, in the order given. Pure: no clock, no I/O. An event that throws is
 * skipped like any other bad event; what came before it and what follows still apply.
 */
export declare function replayUnit(events: HarnessEvent[]): ReplayResult;
/** Rebuild a ledger entry from its events; null when there is no ledger.added. */
export declare function replayLedger(events: HarnessEvent[]): LedgerEntry | null;
