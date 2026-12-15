import fs from 'node:fs';
import path from 'node:path';
import type { ToolContext } from '../registry/tools.js';
import { newLedgerId, type EventData, type HarnessEvent } from './events.js';
import { isSafeId, isSafeNamespace } from './local.js';
import { ledgerEventsDir, readEvents, readLedgerEvents } from './log.js';
import { replayLedger } from './replay.js';
import { recordLedger } from './unit-store.js';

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

/** `<root>/<ns>/ledger` */
function ledgerDir(root: string, ns: string): string {
  return path.join(root, ns, 'ledger');
}

function hasStore(root: string): boolean {
  return fs.existsSync(path.join(root, '.git'));
}

/** Replay one entry's events; null unless it has a ledger.added for this very id. */
function replayEntry(events: HarnessEvent[], ns: string, id: string): LedgerEntry | null {
  const entry = replayLedger(events.filter((e) => e.ledger === id && e.repo === ns));
  return entry && entry.id === id ? entry : null;
}

/**
 * The repo's carry-forward ledger: every `<ns>/ledger/<id>/events` stream
 * replayed in git history order. Entries sort by creation time, then id.
 */
export function readLedger(root: string, ns: string): Ledger {
  if (!isSafeNamespace(ns)) return { schema: 1, entries: [] };
  const dir = ledgerDir(root, ns);
  if (!hasStore(root) || !fs.existsSync(dir)) return { schema: 1, entries: [] };
  const ids = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && isSafeId(e.name))
    .map((e) => e.name);
  // One history walk over the whole ledger; events are grouped by the entry they name.
  const { events } = readLedgerEvents(root, ns);
  const entries = ids.map((id) => replayEntry(events, ns, id)).filter((e): e is LedgerEntry => e !== null);
  entries.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  return { schema: 1, entries };
}

/** One ledger entry replayed from its own stream, or null. */
export function readLedgerEntry(root: string, ns: string, id: string): LedgerEntry | null {
  if (!isSafeId(id) || !isSafeNamespace(ns) || !hasStore(root)) return null;
  const dir = ledgerEventsDir(root, ns, id);
  if (!fs.existsSync(dir)) return null;
  return replayEntry(readEvents(root, dir).events, ns, id);
}

/**
 * Add an entry as a `ledger.added` event under a fresh random id (redrawn if
 * the id is already taken locally). Goes through the outgoing redaction and
 * screen; returns the entry as stored.
 */
export function addLedgerEntry(
  ctx: ToolContext,
  ns: string,
  entry: Omit<LedgerEntry, 'id'>,
  newId: () => string = newLedgerId,
): LedgerEntry {
  if (!isSafeNamespace(ns)) throw new Error(`invalid namespace ${JSON.stringify(ns)}`);
  for (let attempt = 0; attempt < 8; attempt++) {
    const id = newId();
    if (!isSafeId(id)) throw new Error(`invalid ledger id ${JSON.stringify(id)}`);
    if (fs.existsSync(path.join(ledgerDir(ctx.vault, ns), id))) continue;
    recordLedger(ctx, ns, id, [{ type: 'ledger.added', data: { entry: { ...entry, id } } }], { message: `ledger: add ${id}` });
    const stored = readLedgerEntry(ctx.vault, ns, id);
    if (!stored) throw new Error(`ledger entry ${id} could not be read back from ${ns}`);
    return stored;
  }
  throw new Error('could not allocate an unused ledger id');
}

/** Record a `ledger.updated` patch on an existing entry and return the replayed entry. */
export function updateLedgerEntry(ctx: ToolContext, ns: string, id: string, patch: LedgerPatch): LedgerEntry {
  if (!isSafeId(id)) throw new Error(`invalid ledger id ${JSON.stringify(id)}`);
  if (!readLedgerEntry(ctx.vault, ns, id)) throw new Error(`no ledger entry ${id} in ${ns}`);
  recordLedger(ctx, ns, id, [{ type: 'ledger.updated', data: { patch } }], { message: `ledger: update ${id}` });
  const stored = readLedgerEntry(ctx.vault, ns, id);
  if (!stored) throw new Error(`ledger entry ${id} could not be read back from ${ns}`);
  return stored;
}

/** Entries that still carry forward (not closed). */
export function openEntries(ledger: Ledger): LedgerEntry[] {
  return ledger.entries.filter((e) => e.status !== 'closed');
}
