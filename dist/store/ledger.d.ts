import type { ToolContext } from '../registry/tools.js';
import { type EventData } from './events.js';
export type LedgerKind = 'ask' | 'landing';
export type LedgerStatus = 'open' | 'rechecked' | 'closed';
export interface LedgerEntry {
    id: string;
    repo: string;
    kind: LedgerKind;
    text: string;
    origin_unit: string | null;
    created_at: string;
    status: LedgerStatus;
    last_checked_unit?: string;
    notes?: string[];
    closed_reason?: string;
}
export interface Ledger {
    schema: 1;
    entries: LedgerEntry[];
}
export type LedgerPatch = EventData<'ledger.updated'>['patch'];
/**
 * The repo's carry-forward ledger: every `<ns>/ledger/<id>/events` stream
 * replayed in git history order. Entries sort by creation time, then id.
 */
export declare function readLedger(root: string, ns: string): Ledger;
/** One ledger entry replayed from its own stream, or null. */
export declare function readLedgerEntry(root: string, ns: string, id: string): LedgerEntry | null;
/**
 * Add an entry as a `ledger.added` event under a fresh random id (redrawn if
 * the id is already taken locally). Goes through the outgoing redaction and
 * screen; returns the entry as stored.
 */
export declare function addLedgerEntry(ctx: ToolContext, ns: string, entry: Omit<LedgerEntry, 'id'>, newId?: () => string): LedgerEntry;
/** Record a `ledger.updated` patch on an existing entry and return the replayed entry. */
export declare function updateLedgerEntry(ctx: ToolContext, ns: string, id: string, patch: LedgerPatch): LedgerEntry;
/** Entries that still carry forward (not closed). */
export declare function openEntries(ledger: Ledger): LedgerEntry[];
