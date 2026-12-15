import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { dispatch } from '../../src/registry/tools.js';
import { eventsDir, readEvents } from '../../src/store/log.js';
import { replayUnit } from '../../src/store/replay.js';
import { namespaceFor } from '../../src/store/units.js';
import { evidenceTool } from '../../src/tools/evidence.js';
import { execTool } from '../../src/tools/exec.js';
import { specTool } from '../../src/tools/spec.js';
import { unitTool } from '../../src/tools/unit.js';
import { vcsTool } from '../../src/tools/vcs.js';
import { makeCtx } from '../helpers/ctx.js';
import { makeRepo, runGit } from '../helpers/git.js';
import { unitDirFor } from '../helpers/units.js';

describe('a unit flow on the event store', () => {
  it('start, spec, advance, exec run, evidence and vcs commit replay to the state the old flow wrote', async () => {
    const repo = makeRepo({ 'README.md': 'hello\n' }, { remote: false });
    const ctx = makeCtx({ cwd: repo });
    const ok = async (r: Promise<{ envelope: { ok: boolean; summary: string } }>) => {
      const x = await r;
      expect(x.envelope.ok, x.envelope.summary).toBe(true);
      return x;
    };

    await ok(dispatch(unitTool, { action: 'start', source: 'ticket', ref: 'EF-1' }, ctx));
    await ok(dispatch(specTool, { action: 'record', id: 'EF-1', title: 'Export button', body: 'Add an export button.' }, ctx));
    await ok(dispatch(specTool, { action: 'criteria', id: 'EF-1', set: ['Button visible'] }, ctx));
    await ok(dispatch(unitTool, { action: 'advance', id: 'EF-1', to: 'build' }, ctx));
    await ok(dispatch(vcsTool, { action: 'branch', id: 'EF-1' }, ctx));
    await ok(dispatch(execTool, { action: 'run', id: 'EF-1', command: 'echo green' }, ctx));
    await ok(dispatch(evidenceTool, { action: 'record', id: 'EF-1', kind: 'self_critique', payload: { findings: [] } }, ctx));
    await ok(dispatch(evidenceTool, { action: 'record', id: 'EF-1', kind: 'pii', payload: { findings: [] } }, ctx));
    fs.writeFileSync(path.join(repo, 'feature.txt'), 'new\n');
    const commit = await ok(dispatch(vcsTool, { action: 'commit', id: 'EF-1', message: 'EF-1: add export' }, ctx));
    expect(commit.envelope).toMatchObject({ data: { stage: 'review', cycle: 0 } });

    // Replay straight from the store, independent of the facade's working directory.
    const ns = namespaceFor(ctx.cwd);
    const { events, skipped } = readEvents(ctx.vault, eventsDir(ctx.vault, ns, 'EF-1'));
    expect(skipped).toEqual([]);
    const { state, skipped: notApplied } = replayUnit(events);
    expect(notApplied).toEqual([]);
    const s = state!;
    const sha = runGit(['rev-parse', 'HEAD'], repo);
    const at = '2026-09-04T12:00:00.000Z';

    // What the state.json flow wrote for the same calls.
    expect(s).toMatchObject({
      id: 'EF-1', repo: ns, tracked: true, stage: 'review', cycle: 0, kind: 'feature', mode: 'thorough',
      branch: 'EF-1-export-button', source: { kind: 'ticket', ref: 'EF-1', pinned: false }, pr: null,
    });
    expect(s.evidence.map((e) => [e.kind, e.cycle])).toEqual([['self_critique', 0], ['pii', 0]]);
    expect(s.runs).toHaveLength(1);
    expect(s.runs[0]).toMatchObject({ command: 'echo green', exit: 0, cycle: 0, summary: 'green' });
    expect(s.commits).toEqual([{ sha, message: 'EF-1: add export', at, cycle: 0, files: ['feature.txt'] }]);
    expect(s.timers.map((t) => [t.stage, t.ended_at])).toEqual([['define', at], ['build', at], ['review', null]]);
    expect(s.worktree).toBeNull();
    expect(s.history!.map((h) => h.replace(`${at} `, ''))).toEqual([
      'unit started from ticket EF-1 in mode thorough',
      'requirement recorded: Export button (kind feature)',
      'acceptance criteria set (1)',
      'advance: define -> build',
      'branch created: EF-1-export-button',
      `run ${s.runs[0]!.id}: echo green -> exit 0`,
      'evidence recorded: self_critique (cycle 0)',
      'evidence recorded: pii (cycle 0)',
      `commit ${sha.slice(0, 7)}: EF-1: add export (-> review)`,
    ]);

    // requirement.md was captured as a doc, and its latest version is the working copy.
    expect(Object.keys(s.docs!)).toContain('requirement.md');
    const working = fs.readFileSync(path.join(unitDirFor(ctx, 'EF-1'), 'requirement.md'), 'utf8');
    expect(fs.readFileSync(path.join(ctx.vault, s.docs!['requirement.md']!), 'utf8')).toBe(working);
    expect(working).toContain('Button visible');
    expect(events.filter((e) => e.type === 'doc.written' && (e.data as { name: string }).name === 'requirement.md')).toHaveLength(2);
    expect(fs.existsSync(path.join(ctx.vault, ns, 'units', 'EF-1', 'state.json'))).toBe(false);
  });
});
