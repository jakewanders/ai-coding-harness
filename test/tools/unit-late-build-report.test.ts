import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveMode } from '../../src/modes.js';
import { routeNext } from '../../src/conductor/route.js';
import { deriveStatus } from '../../src/team/claims.js';
import { dispatch, type ToolContext } from '../../src/registry/tools.js';
import type { EventDraft } from '../../src/store/events.js';
import { evidenceTool } from '../../src/tools/evidence.js';
import { execTool } from '../../src/tools/exec.js';
import { specTool } from '../../src/tools/spec.js';
import { unitTool } from '../../src/tools/unit.js';
import { vcsTool } from '../../src/tools/vcs.js';
import { makeCtx } from '../helpers/ctx.js';
import { makeRepo } from '../helpers/git.js';
import { moveTo, seed, stateOf } from '../helpers/units.js';
import { ok, startUnit, ada, makeWorld } from '../helpers/world.js';

const buildReport = (id: string) => ({ action: 'report', id, stage: 'build', outcome: 'done', summary: 'built and committed' });
const commit = (sha: string, cycle: number, at: string): EventDraft => ({ type: 'commit.recorded', data: { commit: { sha, message: 'work', at, cycle, files: [] } } });
const route = (ctx: ToolContext, id: string) => routeNext(stateOf(ctx, id), resolveMode('thorough', ctx.config.config));

describe('the build report after vcs commit moved the unit to review (R61)', () => {
  it('is accepted after a real vcs commit, and routing is unchanged', async () => {
    const repo = makeRepo({ 'README.md': 'hello\n' }, { remote: false });
    const ctx = makeCtx({ cwd: repo });
    await ok(unitTool, { action: 'start', source: 'ticket', ref: 'EB-1' }, ctx);
    await ok(specTool, { action: 'record', id: 'EB-1', title: 'Export button', body: 'Add an export button.' }, ctx);
    await ok(specTool, { action: 'criteria', id: 'EB-1', set: ['Button visible'] }, ctx);
    await ok(unitTool, { action: 'advance', id: 'EB-1', to: 'build' }, ctx);
    await ok(vcsTool, { action: 'branch', id: 'EB-1' }, ctx);
    await ok(execTool, { action: 'run', id: 'EB-1', command: 'echo green' }, ctx);
    await ok(evidenceTool, { action: 'record', id: 'EB-1', kind: 'self_critique', payload: { findings: [] } }, ctx);
    await ok(evidenceTool, { action: 'record', id: 'EB-1', kind: 'pii', payload: { findings: [] } }, ctx);
    fs.writeFileSync(path.join(repo, 'feature.txt'), 'new\n');
    await ok(vcsTool, { action: 'commit', id: 'EB-1', message: 'EB-1: add export' }, ctx);
    const before = route(ctx, 'EB-1');
    const r = await ok(unitTool, buildReport('EB-1'), ctx);
    expect(r.envelope.data).toMatchObject({ report: { stage: 'build', cycle: 0, outcome: 'done', late: true } });
    const after = stateOf(ctx, 'EB-1');
    expect(after.stage).toBe('review');
    expect(after.reports!.build).toHaveLength(1);
    expect(route(ctx, 'EB-1')).toEqual(before);
    expect(before).toMatchObject({ next: 'review', decision: 'proceed' });
  });

  it('never routes the retry build after review: unit route stays at build until a new build report', async () => {
    const repo = makeRepo({ 'README.md': 'hello\n' }, { remote: false });
    const ctx = makeCtx({ cwd: repo });
    await ok(unitTool, { action: 'start', source: 'ticket', ref: 'EB-7' }, ctx);
    await ok(specTool, { action: 'record', id: 'EB-7', title: 'Export button', body: 'Add an export button.' }, ctx);
    await ok(specTool, { action: 'criteria', id: 'EB-7', set: ['Button visible'] }, ctx);
    await ok(unitTool, { action: 'advance', id: 'EB-7', to: 'build' }, ctx);
    await ok(vcsTool, { action: 'branch', id: 'EB-7' }, ctx);
    await ok(execTool, { action: 'run', id: 'EB-7', command: 'echo green' }, ctx);
    await ok(evidenceTool, { action: 'record', id: 'EB-7', kind: 'self_critique', payload: { findings: [] } }, ctx);
    await ok(evidenceTool, { action: 'record', id: 'EB-7', kind: 'pii', payload: { findings: [] } }, ctx);
    fs.writeFileSync(path.join(repo, 'feature.txt'), 'new\n');
    await ok(vcsTool, { action: 'commit', id: 'EB-7', message: 'EB-7: add export' }, ctx);
    await ok(unitTool, buildReport('EB-7'), ctx);
    await ok(unitTool, { action: 'report', id: 'EB-7', stage: 'review', outcome: 'done', summary: 'fix it', verdict: 'needs_attention' }, ctx);
    const back = await ok(unitTool, { action: 'route', id: 'EB-7' }, ctx);
    expect(back.envelope.data).toMatchObject({ decision: 'retry', next: 'build' });
    expect(stateOf(ctx, 'EB-7')).toMatchObject({ stage: 'build', cycle: 0 });
    expect(route(ctx, 'EB-7')).toMatchObject({ next: 'build', decision: 'proceed' });
    const again = await ok(unitTool, { action: 'route', id: 'EB-7' }, ctx);
    expect(again.envelope.data).toMatchObject({ decision: 'proceed', next: 'build' });
    expect(stateOf(ctx, 'EB-7')).toMatchObject({ stage: 'build', cycle: 0 });
    expect(deriveStatus(stateOf(ctx, 'EB-7'), new Map(), ctx.now(), 120)).toBe('in_progress');
    await ok(unitTool, { action: 'report', id: 'EB-7', stage: 'build', outcome: 'done', summary: 'reworked' }, ctx);
    expect(route(ctx, 'EB-7')).toMatchObject({ next: 'review', decision: 'proceed' });
  });

  it('a late failed build report counts toward no failure cap at the retry build', async () => {
    const ctx = makeWorld().as(ada);
    await startUnit(ctx, 'EB-8');
    moveTo(ctx, 'EB-8', 'build');
    seed(ctx, 'EB-8', [commit('a'.repeat(40), 0, '2026-09-04T12:00:00.000Z')]);
    moveTo(ctx, 'EB-8', 'review');
    await ok(unitTool, { action: 'report', id: 'EB-8', stage: 'build', outcome: 'blocked', summary: 'stuck', questions: [] }, ctx);
    await ok(unitTool, { action: 'report', id: 'EB-8', stage: 'review', outcome: 'done', summary: 'fix it', verdict: 'needs_attention' }, ctx);
    moveTo(ctx, 'EB-8', 'build');
    expect(route(ctx, 'EB-8')).toMatchObject({ next: 'build', decision: 'proceed' });
    expect(deriveStatus(stateOf(ctx, 'EB-8'), new Map(), ctx.now(), 120)).toBe('in_progress');
  });

  it('is accepted in a later cycle and lands on the cycle it built in', async () => {
    const ctx = makeWorld().as(ada);
    await startUnit(ctx, 'EB-2');
    moveTo(ctx, 'EB-2', 'build', '2026-09-04T10:00:00.000Z');
    seed(ctx, 'EB-2', [commit('a'.repeat(40), 0, '2026-09-04T10:05:00.000Z')]);
    moveTo(ctx, 'EB-2', 'review', '2026-09-04T10:05:00.000Z');
    await ok(unitTool, { action: 'report', id: 'EB-2', stage: 'review', outcome: 'done', summary: 'fix it', verdict: 'needs_attention' }, ctx);
    moveTo(ctx, 'EB-2', 'build', '2026-09-04T10:10:00.000Z');
    seed(ctx, 'EB-2', [commit('b'.repeat(40), 0, '2026-09-04T10:15:00.000Z')]);
    moveTo(ctx, 'EB-2', 'review', '2026-09-04T10:15:00.000Z');
    expect(stateOf(ctx, 'EB-2').cycle).toBe(1);
    const before = route(ctx, 'EB-2');
    const r = await ok(unitTool, buildReport('EB-2'), ctx);
    expect(r.envelope.data).toMatchObject({ report: { stage: 'build', cycle: 0 } });
    expect(route(ctx, 'EB-2')).toEqual(before);
  });

  it('is refused at review with no commit this cycle', async () => {
    const ctx = makeWorld().as(ada);
    await startUnit(ctx, 'EB-3');
    moveTo(ctx, 'EB-3', 'review');
    const r = await dispatch(unitTool, buildReport('EB-3'), ctx);
    expect(r.envelope.ok).toBe(false);
    expect(r.text).toMatch(/is at review, not build/);
  });

  it('is refused in a later cycle when only an earlier build committed', async () => {
    const ctx = makeWorld().as(ada);
    await startUnit(ctx, 'EB-4');
    moveTo(ctx, 'EB-4', 'build', '2026-09-04T10:00:00.000Z');
    seed(ctx, 'EB-4', [commit('a'.repeat(40), 0, '2026-09-04T10:05:00.000Z')]);
    moveTo(ctx, 'EB-4', 'review', '2026-09-04T10:05:00.000Z');
    await ok(unitTool, { action: 'report', id: 'EB-4', stage: 'review', outcome: 'done', summary: 'fix it', verdict: 'needs_attention' }, ctx);
    moveTo(ctx, 'EB-4', 'build', '2026-09-04T10:10:00.000Z');
    moveTo(ctx, 'EB-4', 'review', '2026-09-04T10:15:00.000Z');
    const r = await dispatch(unitTool, buildReport('EB-4'), ctx);
    expect(r.envelope.ok).toBe(false);
    expect(r.text).toMatch(/is at review, not build/);
  });

  it('is refused once a review report exists for the cycle', async () => {
    const ctx = makeWorld().as(ada);
    await startUnit(ctx, 'EB-5');
    moveTo(ctx, 'EB-5', 'build');
    seed(ctx, 'EB-5', [commit('a'.repeat(40), 0, '2026-09-04T12:00:00.000Z')]);
    moveTo(ctx, 'EB-5', 'review');
    await ok(unitTool, { action: 'report', id: 'EB-5', stage: 'review', outcome: 'done', summary: 'good', verdict: 'ship' }, ctx);
    const r = await dispatch(unitTool, buildReport('EB-5'), ctx);
    expect(r.envelope.ok).toBe(false);
    expect(r.text).toMatch(/is at review, not build/);
  });

  it('still refuses a build report at any other stage', async () => {
    const ctx = makeWorld().as(ada);
    await startUnit(ctx, 'EB-6');
    moveTo(ctx, 'EB-6', 'build');
    seed(ctx, 'EB-6', [commit('a'.repeat(40), 0, '2026-09-04T12:00:00.000Z')]);
    moveTo(ctx, 'EB-6', 'pr');
    const r = await dispatch(unitTool, buildReport('EB-6'), ctx);
    expect(r.envelope.ok).toBe(false);
    expect(r.text).toMatch(/is at pr, not build/);
  });
});
