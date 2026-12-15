import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { dispatch, type ToolContext, type ToolResult } from '../../src/registry/tools.js';
import { EVENT_SCHEMA, newEventId, type HarnessEvent } from '../../src/store/events.js';
import { readLedger } from '../../src/store/ledger.js';
import { ensureStore, eventsDir, ledgerEventsDir, readEvents, readNamespaceEvents } from '../../src/store/log.js';
import { namespaceFor } from '../../src/store/units.js';
import { ledgerTool } from '../../src/tools/ledger.js';
import { recallTool } from '../../src/tools/recall.js';
import { unitTool } from '../../src/tools/unit.js';
import { makeCtx } from '../helpers/ctx.js';
import { makeRepo, runGit } from '../helpers/git.js';
import { makeTmpDir } from '../helpers/tmp.js';
import { T0, bob } from '../helpers/world.js';

function checkout(remote: string): ToolContext {
  const cwd = makeRepo({ 'README.md': 'x\n' }, { remote });
  const env = { ...process.env, HARNESS_LOCAL: path.join(makeTmpDir('event-depth-machine'), 'local') };
  return makeCtx({ cwd, env });
}

const call = (ctx: ToolContext, tool: Parameters<typeof dispatch>[0], params: Record<string, unknown>): Promise<ToolResult> =>
  dispatch(tool, params, ctx);

/** Files committed as they are, as a teammate's commit would bring them: no writer checks. */
function commitRaw(ctx: ToolContext, files: Record<string, string>): void {
  ensureStore(ctx.vault);
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(ctx.vault, rel)), { recursive: true });
    fs.writeFileSync(path.join(ctx.vault, rel), content);
  }
  runGit(['add', '--', ...Object.keys(files)], ctx.vault);
  runGit(['commit', '-q', '-m', 'teammate'], ctx.vault);
}

const json = (ev: HarnessEvent): string => JSON.stringify(ev, null, 2) + '\n';

describe('events are read only at the layout depth (closing review I2)', () => {
  it('the review probe: a ledger add nested in a unit tree is refused, and pr-8 stays startable', async () => {
    const ctx = checkout('https://github.com/acme/web.git');
    await call(ctx, unitTool, { action: 'start', source: 'ticket', ref: 'LED-1' });
    const head = runGit(['rev-parse', 'HEAD'], ctx.vault);
    const added = await call(ctx, ledgerTool, { action: 'add', repo: 'github.com/acme/web/units/pr-8/events', kind: 'ask', text: 'x' });
    expect(added.envelope.ok, added.text).toBe(false);
    expect(added.text).toMatch(/github\.com\/acme\/web/);
    expect(runGit(['rev-parse', 'HEAD'], ctx.vault)).toBe(head);
    expect(fs.existsSync(path.join(ctx.vault, 'github.com/acme/web/units/pr-8'))).toBe(false);
    const started = await call(ctx, unitTool, { action: 'start', source: 'pr', ref: '#8', text: 'real pr' });
    expect(started.envelope.ok, started.text).toBe(true);
  });

  it.each([
    'github.com/acme/web/units/led-1/events',
    'github.com/acme/web/units/LED-1/x',
    'github.com/acme/web/ledger/l-1',
  ])('a typed namespace inside an existing units or ledger folder (%s) is refused and creates nothing', async (repo) => {
    const ctx = checkout('https://github.com/acme/web.git');
    await call(ctx, unitTool, { action: 'start', source: 'ticket', ref: 'LED-1' });
    await call(ctx, ledgerTool, { action: 'add', kind: 'ask', text: 'mine' });
    const head = runGit(['rev-parse', 'HEAD'], ctx.vault);
    const r = await call(ctx, ledgerTool, { action: 'add', repo, kind: 'ask', text: 'x' });
    expect(r.envelope.ok, r.text).toBe(false);
    expect(runGit(['rev-parse', 'HEAD'], ctx.vault)).toBe(head);
    expect(runGit(['status', '--porcelain', '--untracked-files=all'], ctx.vault)).toBe('');
    const nested = fs.readdirSync(path.join(ctx.vault, 'github.com/acme/web'), { recursive: true }).map(String)
      .filter((p) => /\/events\/.*\/|ledger\/[^/]+\/(?!events)/.test(p));
    expect(nested).toEqual([]);
  });

  it('a namespace that merely has a units segment still works', async () => {
    const ctx = checkout('https://github.com/acme/web.git');
    await call(ctx, unitTool, { action: 'start', source: 'ticket', ref: 'LED-1' });
    for (const repo of ['github.com/acme/units', 'units/units', 'github.com/acme/web-units/units/x']) {
      const r = await call(ctx, ledgerTool, { action: 'add', repo, kind: 'ask', text: 'x' });
      expect(r.envelope.ok, `${repo}: ${r.text}`).toBe(true);
    }
  });

  it('a committed file below an events folder is never read as an event of that unit', async () => {
    const ctx = checkout('https://github.com/acme/web.git');
    const ns = namespaceFor(ctx.cwd);
    const at = new Date(T0 + 1000);
    const stray: HarnessEvent = { schema: EVENT_SCHEMA, id: newEventId(at, bob), repo: ns, unit: 'pr-8', type: 'history.note', at: at.toISOString(), actor: bob, data: { text: 'x' } };
    commitRaw(ctx, {
      [`${ns}/units/pr-8/events/ledger/L-1/events/${stray.id}.json`]: json(stray),
      [`${ns}/units/pr-8/events/sub/junk.json`]: '{ not json',
      [`${ns}/units/pr-8/junk.json`]: '{ not json',
      [`${ns}/units/junk.json`]: '{ not json',
    });
    expect(readEvents(ctx.vault, eventsDir(ctx.vault, ns, 'pr-8'))).toEqual({ events: [], skipped: [] });
    expect(readNamespaceEvents(ctx.vault, ns).size).toBe(0);
    const check = await call(ctx, unitTool, { action: 'check', id: 'pr-8' });
    expect(check.envelope.ok, check.text).toBe(true);
    const started = await call(ctx, unitTool, { action: 'start', source: 'pr', ref: '#8', text: 'real pr' });
    expect(started.envelope.ok, started.text).toBe(true);
    const events = readEvents(ctx.vault, eventsDir(ctx.vault, ns, 'pr-8'));
    expect(events.skipped).toEqual([]);
    expect(events.events.map((e) => e.type)).toContain('unit.created');
    expect(readNamespaceEvents(ctx.vault, ns).get('pr-8')?.skipped).toEqual([]);
  });

  it('a committed file below a ledger events folder is never read as a ledger event', async () => {
    const ctx = checkout('https://github.com/acme/web.git');
    const ns = namespaceFor(ctx.cwd);
    const added = await call(ctx, ledgerTool, { action: 'add', kind: 'ask', text: 'mine' });
    const id = (added.envelope.data as { entry: { id: string } }).entry.id;
    const at = new Date(T0 + 1000);
    const closed: HarnessEvent = { schema: EVENT_SCHEMA, id: newEventId(at, bob), repo: ns, unit: null, ledger: id, type: 'ledger.updated', at: at.toISOString(), actor: bob, data: { patch: { status: 'closed' } } };
    commitRaw(ctx, {
      [`${ns}/ledger/${id}/events/deeper/${closed.id}.json`]: json(closed),
      [`${ns}/ledger/${id}/${closed.id}.json`]: json(closed),
    });
    expect(readEvents(ctx.vault, ledgerEventsDir(ctx.vault, ns, id)).events.map((e) => e.type)).toEqual(['ledger.added']);
    expect(readLedger(ctx.vault, ns).entries.map((e) => [e.id, e.status])).toEqual([[id, 'open']]);
  });
});

describe('fix round 1: only a typed namespace is refused for nesting (R74)', () => {
  const outerTyped = (ctx: ToolContext) => call(ctx, ledgerTool, { action: 'add', repo: 'gitlab.com/acme', kind: 'ask', text: 'group ask' });
  const innerWrites = async (ctx: ToolContext, id: string) => {
    const started = await call(ctx, unitTool, { action: 'start', source: 'ticket', ref: id });
    expect(started.envelope.ok, started.text).toBe(true);
    const own = await call(ctx, ledgerTool, { action: 'add', kind: 'ask', text: `own ${id}` });
    expect(own.envelope.ok, own.text).toBe(true);
  };

  it('a typed outer namespace first, then the derived inner repo keeps writing', async () => {
    const ctx = checkout('https://gitlab.com/acme/ledger/web.git');
    expect(namespaceFor(ctx.cwd)).toBe('gitlab.com/acme/ledger/web');
    await innerWrites(ctx, 'W-1');
    const outer = await outerTyped(ctx);
    expect(outer.envelope.ok, outer.text).toBe(true);
    await innerWrites(ctx, 'W-2');
    expect(readLedger(ctx.vault, 'gitlab.com/acme').entries.map((e) => e.text)).toEqual(['group ask']);
    expect(readLedger(ctx.vault, 'gitlab.com/acme/ledger/web').entries.map((e) => e.text).sort()).toEqual(['own W-1', 'own W-2']);
  });

  it('the typed outer namespace before any inner write, then the inner repo writes', async () => {
    const ctx = checkout('https://gitlab.com/acme/ledger/web.git');
    const outer = await outerTyped(ctx);
    expect(outer.envelope.ok, outer.text).toBe(true);
    await innerWrites(ctx, 'W-1');
    expect(readLedger(ctx.vault, 'gitlab.com/acme').entries.map((e) => e.text)).toEqual(['group ask']);
  });

  it('the review probe exactly: with no unit yet the nested add is taken, and pr-8 still starts', async () => {
    const ctx = checkout('https://github.com/acme/web.git');
    const check = await call(ctx, unitTool, { action: 'check', id: 'pr-8' });
    expect(check.envelope.ok, check.text).toBe(true);
    const added = await call(ctx, ledgerTool, { action: 'add', repo: 'github.com/acme/web/units/pr-8/events', kind: 'ask', text: 'x' });
    expect(added.envelope.ok, added.text).toBe(true);
    const started = await call(ctx, unitTool, { action: 'start', source: 'pr', ref: '#8', text: 'real pr' });
    expect(started.envelope.ok, started.text).toBe(true);
  });

  it('recall refuses a typed namespace nested in a units folder that holds streams', async () => {
    const ctx = checkout('https://github.com/acme/web.git');
    await call(ctx, unitTool, { action: 'start', source: 'ticket', ref: 'LED-1' });
    const r = await call(ctx, recallTool, { action: 'search', query: 'x', repo: 'github.com/acme/web/units/led-1/events' });
    expect(r.envelope.ok, r.text).toBe(false);
    expect(r.text).toMatch(/inside the units folder of github\.com\/acme\/web/);
  });
});
