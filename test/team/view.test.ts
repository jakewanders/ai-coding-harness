import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ToolContext } from '../../src/registry/tools.js';
import { workdirPath } from '../../src/store/local.js';
import { eventsDir, readEvents } from '../../src/store/log.js';
import { replayUnit } from '../../src/store/replay.js';
import { createUnit, namespaceFor, record, type UnitCreatedData } from '../../src/store/unit-store.js';
import { withDocs } from '../../src/store/units.js';
import { checkStart } from '../../src/team/check.js';
import type { Actor } from '../../src/team/identity.js';
import { loadTeamView } from '../../src/team/view.js';
import { makeCtx } from '../helpers/ctx.js';
import { runGit } from '../helpers/git.js';

const created: UnitCreatedData = { source: { kind: 'ticket', ref: 'SIT-1', pinned: true }, mode: 'standard', base_branch: 'main', tracked: true, kind: 'feature' };
const maria: Actor = { email: 'maria@example.com', name: 'Maria Lopez', agent: 'sess-maria', machine: 'm2' };

function as(ctx: ToolContext, actor: Actor, at: string): ToolContext {
  return { ...ctx, actor, now: () => new Date(at) };
}

describe('loadTeamView', () => {
  it('replays every unit, reads predicted files from shared docs and committed files from commits', () => {
    const ctx = makeCtx();
    const ns = namespaceFor(ctx.cwd);
    const mc = as(ctx, maria, '2026-09-04T11:55:00.000Z');
    const a = createUnit(mc, ns, 'SIT-1', created, null);
    withDocs(a.dir, { 'requirement.md': '# Req\n\nFiles: src/a.ts, src/b.ts\n', 'plan.md': 'Edit `src/c.ts` too.\n' }, () => record(mc, a, []));
    record(mc, a, [{ type: 'commit.recorded', data: { commit: { sha: 'a'.repeat(40), message: 'm', at: '2026-09-04T11:56:00.000Z', cycle: 0, files: ['src/z.ts'] } } }]);
    const b = createUnit(ctx, ns, 'SIT-2', created, null);
    withDocs(b.dir, { 'requirement.md': 'Files: src/a.ts\n' }, () => record(ctx, b, []));

    const view = loadTeamView(ctx);
    expect(view.ns).toBe(ns);
    expect([...view.units.keys()].sort()).toEqual(['SIT-1', 'SIT-2']);
    expect(view.units.get('SIT-1')!.claim?.email).toBe(maria.email);
    expect(view.files.get('SIT-1')).toEqual({ predicted: ['src/a.ts', 'src/b.ts', 'src/c.ts'], committed: ['src/z.ts'] });
    expect(view.files.get('SIT-2')).toEqual({ predicted: ['src/a.ts'], committed: [] });
    // the check runs on it: SIT-2 (mine) overlaps Maria's in-flight SIT-1 and is not warned about its own claim
    const codes = checkStart('SIT-2', ctx.actor!, view, new Date('2026-09-04T12:00:00.000Z'), 120).map((w) => w.code);
    expect(codes).toEqual(['file_overlap']);
  });

  it('equals per-unit replay and writes nothing', () => {
    const ctx = makeCtx();
    const ns = namespaceFor(ctx.cwd);
    createUnit(ctx, ns, 'SIT-1', created, 'pinned source\n');
    createUnit(ctx, ns, 'SIT-2', created, null);
    const head = runGit(['rev-parse', 'HEAD'], ctx.vault);
    const view = loadTeamView(ctx);
    for (const id of ['SIT-1', 'SIT-2']) {
      expect(view.units.get(id)).toEqual(replayUnit(readEvents(ctx.vault, eventsDir(ctx.vault, ns, id)).events).state);
    }
    expect(runGit(['rev-parse', 'HEAD'], ctx.vault)).toBe(head);
    expect(runGit(['status', '--porcelain'], ctx.vault)).toBe('');
  });

  it('does not create workdirs', () => {
    const ctx = makeCtx();
    const ns = namespaceFor(ctx.cwd);
    createUnit(ctx, ns, 'SIT-1', created, 'src\n');
    const dir = workdirPath(ctx.env, ns, 'SIT-1');
    fs.rmSync(dir, { recursive: true });
    loadTeamView(ctx);
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('is empty when there is no store, and for another namespace', () => {
    const ctx = makeCtx();
    expect(loadTeamView(ctx).units.size).toBe(0);
    createUnit(ctx, namespaceFor(ctx.cwd), 'SIT-1', created, null);
    expect(loadTeamView(ctx, { ns: 'github.com/other/app' }).units.size).toBe(0);
  });
});
