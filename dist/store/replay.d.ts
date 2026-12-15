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
 * skipped like any other bad event; what came before it and what follows still apply. With `stream` (the namespace
 * and unit of the path the events were read from), an event that names any other is skipped (R69), so a forged
 * stream can't claim another namespace's unit and its docs.
 */
export declare function replayUnit(events: HarnessEvent[], stream?: {
    repo: string;
    unit: string;
}): ReplayResult;
/** Rebuild a ledger entry from its events; null when there is no ledger.added. */
export declare function replayLedger(events: HarnessEvent[]): LedgerEntry | null;
