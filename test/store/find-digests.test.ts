import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dispatch, type ToolContext, type ToolResult } from '../../src/registry/tools.js';
import { findDigests } from '../../src/store/index.js';
import { namespaceFor } from '../../src/store/units.js';
import { digestTool } from '../../src/tools/digest.js';
import { unitTool } from '../../src/tools/unit.js';
import { makeCtx } from '../helpers/ctx.js';
import { makeRepo } from '../helpers/git.js';
import { makeTmpDir } from '../helpers/tmp.js';

function checkout(remote: string, vault?: string): ToolContext {
  const cwd = makeRepo({ 'README.md': 'x\n' }, { remote });
  const env = {
    ...process.env,
    HARNESS_LOCAL: path.join(makeTmpDir('find-digests-machine'), 'local'),
    ...(vault ? { HARNESS_VAULT: vault } : {}),
  };
  return makeCtx({ cwd, env });
}

const call = (ctx: ToolContext, tool: Parameters<typeof dispatch>[0], params: Record<string, unknown>): Promise<ToolResult> =>
  dispatch(tool, params, ctx);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('findDigests reads the tracked file list (closing review m3)', () => {
  it('finds each digest by its right-anchored path without walking the store', async () => {
    const web = checkout('https://github.com/acme/web.git');
    const units = checkout('https://github.com/units/units.git', web.vault);
    for (const [ctx, id] of [[web, 'DIG-1'], [units, 'DIG-2']] as const) {
      await call(ctx, unitTool, { action: 'start', source: 'ticket', ref: id });
      await call(ctx, digestTool, { action: 'write', id, summary: `zebra ${id}`, decisions: [] });
    }
    for (const id of ['NOD-1', 'NOD-2', 'NOD-3']) await call(web, unitTool, { action: 'start', source: 'ticket', ref: id });
    // Present on disk but never committed: not a digest of the store.
    fs.mkdirSync(path.join(web.vault, 'github.com/acme/web/units/NOD-1/docs/digest.md'), { recursive: true });
    fs.writeFileSync(path.join(web.vault, 'github.com/acme/web/units/NOD-1/docs/digest.md/x.md'), '# untracked\n');

    const readdir = vi.spyOn(fs, 'readdirSync');
    const found = findDigests(web.vault).map((d) => [d.repo, d.id]).sort();
    expect(found).toEqual([[namespaceFor(web.cwd), 'DIG-1'], [namespaceFor(units.cwd), 'DIG-2']].sort());
    expect(readdir).not.toHaveBeenCalled();
  });

  it('fix round 1: a folder that is not a store has no digests, even inside another checkout', () => {
    expect(findDigests(path.join(makeTmpDir('find-digests-none'), 'absent'))).toEqual([]);
    const inside = path.join(makeRepo({ 'x/units/A-1/docs/digest.md/a.md': '# x\n', 'x/units/A-1/events/e.json': '{}\n' }), 'x');
    expect(findDigests(inside)).toEqual([]);
  });
});
