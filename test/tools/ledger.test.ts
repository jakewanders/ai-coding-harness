import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { dispatch } from '../../src/registry/tools.js';
import { ledgerEventsDir, readEvents } from '../../src/store/log.js';
import { addLedgerEntry, readLedger, updateLedgerEntry } from '../../src/store/ledger.js';
import { isSafeId } from '../../src/store/local.js';
import { namespaceFor } from '../../src/store/units.js';
import { evidenceTool } from '../../src/tools/evidence.js';
import { ledgerTool } from '../../src/tools/ledger.js';
import { unitTool } from '../../src/tools/unit.js';
import { startAnother } from '../helpers/claims.js';
import { makeCtx } from '../helpers/ctx.js';
import { moveTo, stateOf } from '../helpers/units.js';
import { makeRepo } from '../helpers/git.js';

const LEDGER_ID = /^L-[0-9A-HJKMNP-TV-Z]{6}$/;

async function ctxWithUnits(ids = ['LG-1', 'LG-2']) {
  const ctx = makeCtx({ cwd: makeRepo({ 'README.md': 'x' }) });
  for (const [i, id] of ids.entries()) {
    if (i === 0) await dispatch(unitTool, { action: 'start', source: 'ticket', ref: id }, ctx);
    else await startAnother(ctx, { source: 'ticket', ref: id });
  }
  return ctx;
}

async function add(ctx: ReturnType<typeof makeCtx>, input: Record<string, unknown>): Promise<string> {
  const r = await dispatch(ledgerTool, { action: 'add', ...input }, ctx);
  expect(r.envelope.ok, r.text).toBe(true);
  return (r.envelope.data as { entry: { id: string } }).entry.id;
}

async function gate(ctx: ReturnType<typeof makeCtx>, id: string) {
  moveTo(ctx, id, 'review');
  const r = await dispatch(evidenceTool, { action: 'check', id, gate: 'ledger_reverified' }, ctx);
  return r.envelope.data as { status: string; severity: string; remedy?: string };
}

describe('ledger add and list', () => {
  it('adds entries as events and lists them, filtered by status', async () => {
    const ctx = await ctxWithUnits();
    const ns = namespaceFor(ctx.cwd);
    const a = await dispatch(ledgerTool, { action: 'add', kind: 'ask', text: 'Keep the export CSV header stable', id: 'LG-1' }, ctx);
    expect(a.envelope.ok).toBe(true);
    const first = (a.envelope.data as { entry: { id: string } }).entry.id;
    expect(first).toMatch(LEDGER_ID);
    expect(a.envelope.data).toMatchObject({ entry: { repo: ns, kind: 'ask', text: 'Keep the export CSV header stable', origin_unit: 'LG-1', status: 'open', created_at: '2026-09-04T12:00:00.000Z' } });
    const second = await add(ctx, { kind: 'landing', text: 'Auth middleware now rejects expired tokens' });
    expect(second).not.toBe(first);
    const { events } = readEvents(ctx.vault, ledgerEventsDir(ctx.vault, ns, first));
    expect(events.map((e) => [e.type, e.unit, e.ledger])).toEqual([['ledger.added', null, first]]);
    expect(fs.existsSync(path.join(ctx.vault, ns, 'ledger.json'))).toBe(false);
    const all = await dispatch(ledgerTool, { action: 'list' }, ctx);
    expect((all.envelope.data as { entries: unknown[] }).entries).toHaveLength(2);
    expect(all.text).toContain('Keep the export CSV header stable');
    const other = await dispatch(ledgerTool, { action: 'list', repo: 'local/elsewhere' }, ctx);
    expect((other.envelope.data as { entries: unknown[] }).entries).toEqual([]);
    await dispatch(ledgerTool, { action: 'close', entry: second, reason: 'superseded' }, ctx);
    const open = await dispatch(ledgerTool, { action: 'list', status: 'open' }, ctx);
    expect((open.envelope.data as { entries: Array<{ id: string }> }).entries.map((e) => e.id)).toEqual([first]);
    expect(readLedger(ctx.vault, ns).entries.find((e) => e.id === second)).toMatchObject({ status: 'closed', closed_reason: 'superseded' });
  });

  it('rejects unknown and unsafe entries', async () => {
    const ctx = await ctxWithUnits();
    expect((await dispatch(ledgerTool, { action: 'recheck', entry: 'L-ZZZZZZ', id: 'LG-1' }, ctx)).envelope.ok).toBe(false);
    expect((await dispatch(ledgerTool, { action: 'close', entry: 'L-ZZZZZZ', reason: 'x' }, ctx)).envelope.ok).toBe(false);
    expect((await dispatch(ledgerTool, { action: 'close', entry: '../x', reason: 'x' }, ctx)).envelope.ok).toBe(false);
    expect((await dispatch(ledgerTool, { action: 'add', kind: 'ask', text: 't', repo: '../../escape' }, ctx)).envelope.ok).toBe(false);
    // R55: a typed repo that cannot be a namespace is an error, not an empty list.
    const list = await dispatch(ledgerTool, { action: 'list', repo: '../../escape' }, ctx);
    expect(list.envelope.ok).toBe(false);
    expect(list.envelope.summary).toMatch(/not a repo namespace/);
  });

  it('ledger ids from two actors never collide', async () => {
    const ctx = await ctxWithUnits([]);
    const bob = { ...ctx, actor: { email: 'bob@example.test', name: 'Bob', agent: 'agent-b', machine: 'm2' } };
    const ns = namespaceFor(ctx.cwd);
    const base = { repo: ns, kind: 'ask' as const, text: 'x', origin_unit: null, created_at: ctx.now().toISOString(), status: 'open' as const };
    // A forced collision: bob's first draw hits alice's id, so a fresh one is drawn.
    const draws = ['L-AAAAAA', 'L-BBBBBB'];
    const a = addLedgerEntry(ctx, ns, base, () => 'L-AAAAAA');
    const b = addLedgerEntry(bob, ns, { ...base, text: 'y' }, () => draws.shift()!);
    expect([a.id, b.id]).toEqual(['L-AAAAAA', 'L-BBBBBB']);
    // And the default random ids, from both actors.
    const ids = new Set<string>([a.id, b.id]);
    for (let i = 0; i < 10; i++) {
      ids.add(await add(ctx, { kind: 'ask', text: `alice ${i}` }));
      ids.add(await add(bob, { kind: 'ask', text: `bob ${i}` }));
    }
    expect(ids.size).toBe(22);
    for (const id of ids) {
      expect(isSafeId(id)).toBe(true);
      expect(id).toMatch(/^L-[0-9A-Z]{6}$/);
    }
    const entries = readLedger(ctx.vault, ns).entries;
    expect(entries).toHaveLength(22);
    expect(entries.find((e) => e.id === 'L-AAAAAA')!.text).toBe('x');
    expect(entries.find((e) => e.id === 'L-BBBBBB')!.text).toBe('y');
    const authors = new Set(readEvents(ctx.vault, ledgerEventsDir(ctx.vault, ns, 'L-BBBBBB')).events.map((e) => e.actor.email));
    expect([...authors]).toEqual(['bob@example.test']);
  });

  it('ledger update replays onto the entry', async () => {
    const ctx = await ctxWithUnits([]);
    const ns = namespaceFor(ctx.cwd);
    const entry = addLedgerEntry(ctx, ns, { repo: ns, kind: 'landing', text: 'protect the cache', origin_unit: 'LG-1', created_at: ctx.now().toISOString(), status: 'open' });
    updateLedgerEntry(ctx, ns, entry.id, { status: 'rechecked', last_checked_unit: 'LG-2', notes: ['LG-2: fine'] });
    const after = updateLedgerEntry(ctx, ns, entry.id, { notes: ['LG-3: still fine'], last_checked_unit: 'LG-3' });
    const expected = { ...entry, status: 'rechecked', last_checked_unit: 'LG-3', notes: ['LG-2: fine', 'LG-3: still fine'] };
    expect(after).toEqual(expected);
    expect(readLedger(ctx.vault, ns).entries).toEqual([expected]);
    const types = readEvents(ctx.vault, ledgerEventsDir(ctx.vault, ns, entry.id)).events.map((e) => e.type);
    expect(types).toEqual(['ledger.added', 'ledger.updated', 'ledger.updated']);
    expect(() => updateLedgerEntry(ctx, ns, 'L-NOPE00', { status: 'closed' })).toThrow(/no ledger entry/);
  });

  it('ledger writes are screened', async () => {
    const ctx = await ctxWithUnits([]);
    const ns = namespaceFor(ctx.cwd);
    const leak = await dispatch(ledgerTool, { action: 'add', kind: 'ask', text: 'use -----BEGIN RSA PRIVATE KEY-----\nabc\n' }, ctx);
    expect(leak.envelope.ok).toBe(false);
    expect(leak.envelope.summary).toMatch(/refused to write to the team store/);
    expect(readLedger(ctx.vault, ns).entries).toEqual([]);
    expect(fs.existsSync(path.join(ctx.vault, ns, 'ledger'))).toBe(false);
    const id = await add(ctx, { kind: 'ask', text: 'ask carol@example.com before changing exports' });
    expect(readLedger(ctx.vault, ns).entries[0]!.text).toBe('ask <email> before changing exports');
    const note = await dispatch(ledgerTool, { action: 'recheck', entry: id, id: 'LG-1', note: 'key is -----BEGIN RSA PRIVATE KEY-----' }, ctx);
    expect(note.envelope.ok).toBe(false);
    expect(readLedger(ctx.vault, ns).entries[0]!.status).toBe('open');
  });
});

describe('ledger_reverified gate', () => {
  it('passes on an empty ledger, fails with open entries, and recheck flips it for that unit only', async () => {
    const ctx = await ctxWithUnits();
    expect(await gate(ctx, 'LG-1')).toMatchObject({ status: 'pass', severity: 'warn' });
    const id = await add(ctx, { kind: 'ask', text: 'Keep the export CSV header stable', id: 'LG-1' });
    const failing = await gate(ctx, 'LG-1');
    expect(failing.status).toBe('fail');
    expect(failing.remedy).toContain(id);
    const r = await dispatch(ledgerTool, { action: 'recheck', entry: id, id: 'LG-1', note: 'header unchanged in this diff' }, ctx);
    expect(r.envelope.ok).toBe(true);
    expect((r.envelope.data as { entry: { status: string; last_checked_unit: string; notes: string[] } }).entry).toMatchObject({ status: 'rechecked', last_checked_unit: 'LG-1', notes: ['LG-1: header unchanged in this diff'] });
    expect(await gate(ctx, 'LG-1')).toMatchObject({ status: 'pass' });
    expect(await gate(ctx, 'LG-2')).toMatchObject({ status: 'fail' });
    await dispatch(ledgerTool, { action: 'recheck', entry: id, id: 'LG-2' }, ctx);
    expect(await gate(ctx, 'LG-2')).toMatchObject({ status: 'pass' });
    expect(await gate(ctx, 'LG-1')).toMatchObject({ status: 'fail' });
  });

  it('ignores closed entries', async () => {
    const ctx = await ctxWithUnits();
    const id = await add(ctx, { kind: 'landing', text: 'old', id: 'LG-1' });
    await dispatch(ledgerTool, { action: 'close', entry: id, reason: 'done' }, ctx);
    expect(await gate(ctx, 'LG-2')).toMatchObject({ status: 'pass' });
  });
});

describe('briefs', () => {
  it('define and review briefs list the open ledger entries', async () => {
    const ctx = await ctxWithUnits();
    await add(ctx, { kind: 'ask', text: 'Keep the export CSV header stable', id: 'LG-1' });
    const closed = await add(ctx, { kind: 'landing', text: 'Closed thing' });
    await dispatch(ledgerTool, { action: 'close', entry: closed, reason: 'done' }, ctx);
    for (const stage of ['define', 'review']) {
      const r = await dispatch(unitTool, { action: 'brief', id: 'LG-2', stage, quiet: true }, ctx);
      expect(r.text, stage).toContain('## Ledger');
      expect(r.text, stage).toContain('Keep the export CSV header stable');
      expect(r.text, stage).not.toContain('Closed thing');
    }
    const prBrief = await dispatch(unitTool, { action: 'brief', id: 'LG-2', stage: 'pr', quiet: true }, ctx);
    expect(prBrief.text).not.toContain('## Ledger');
    expect(stateOf(ctx, 'LG-2').stage).toBe('define');
  });
});
