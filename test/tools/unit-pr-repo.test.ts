import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { dispatch, type ToolContext } from '../../src/registry/tools.js';
import { namespaceFor } from '../../src/store/units.js';
import { unitTool } from '../../src/tools/unit.js';
import { makeCtx } from '../helpers/ctx.js';
import { makeRepo } from '../helpers/git.js';
import { makeTmpDir } from '../helpers/tmp.js';

function checkout(remote?: string): ToolContext {
  const cwd = makeRepo({ 'README.md': 'x\n' }, remote ? { remote } : {});
  const env = { ...process.env, HARNESS_LOCAL: path.join(makeTmpDir('pr-repo-machine'), 'local') };
  return makeCtx({ cwd, env });
}

const start = (ctx: ToolContext, ref: string) => dispatch(unitTool, { action: 'start', source: 'pr', ref }, ctx);

describe('a pull request of another repo is refused (closing review m8)', () => {
  it.each([
    ['other/lib#7', 'github.com/other/lib'],
    ['acme/lib!7', 'github.com/acme/lib'],
    ['group/sub/web#7', 'github.com/group/sub/web'],
    ['https://github.com/other/lib/pull/7', 'github.com/other/lib'],
    ['https://gitlab.com/acme/lib/-/merge_requests/7', 'gitlab.com/acme/lib'],
  ])('%s', async (ref, repo) => {
    const ctx = checkout('https://github.com/acme/web.git');
    const r = await start(ctx, ref);
    expect(r.envelope.ok, r.text).toBe(false);
    expect(r.text).toContain(repo);
    expect(r.text).toMatch(/start it from/);
    expect(fs.existsSync(path.join(ctx.vault, namespaceFor(ctx.cwd), 'units', 'pr-7'))).toBe(false);
  });

  it.each(['#7', '!7', 'PR #7', 'acme/web#7', 'Acme/Web#7', 'https://github.com/acme/web/pull/7', 'https://github.com/Acme/Web/pull/7/files', 'https://github.com/acme/web.git'])(
    'a ref of this repo (%s) starts as before',
    async (ref) => {
      const ctx = checkout('https://github.com/acme/web.git');
      const r = await start(ctx, ref);
      expect(r.envelope.ok, r.text).toBe(true);
    },
  );

  it('a checkout with no remote has no repo to compare, so it starts as before', async () => {
    const ctx = checkout();
    const r = await start(ctx, 'other/lib#7');
    expect(r.envelope.ok, r.text).toBe(true);
    expect(r.envelope.data).toMatchObject({ id: 'pr-7' });
  });

  it.each([
    ['git@github-work:acme/web.git', 'https://github.com/acme/web/pull/7'],
    ['ssh://git@ssh.github.com:443/acme/web.git', 'https://github.com/acme/web/pull/7'],
    ['https://github.com/acme/web.git', 'https://gitlab.com/acme/web/-/merge_requests/7'],
  ])('fix round 1: origin %s takes %s as its own pull (R74: same path after the host)', async (origin, ref) => {
    const r = await start(checkout(origin), ref);
    expect(r.envelope.ok, r.text).toBe(true);
    expect(r.envelope.data).toMatchObject({ id: 'pr-7' });
  });

  it('fix round 1: an alias origin still refuses a pull of another path', async () => {
    const r = await start(checkout('git@github-work:acme/web.git'), 'https://github.com/other/web/pull/7');
    expect(r.envelope.ok, r.text).toBe(false);
  });

  it.each(['https://github.com/acme/web/pull/7', 'acme/web#7'])('fix round 1: with an explicit id, a pull of another repo (%s) starts (R74)', async (ref) => {
    const ctx = checkout('https://github.com/jake/web.git');
    const r = await dispatch(unitTool, { action: 'start', source: 'pr', ref, id: 'upstream-pr-7' }, ctx);
    expect(r.envelope.ok, r.text).toBe(true);
    expect(r.envelope.data).toMatchObject({ id: 'upstream-pr-7' });
  });

  it('fix round 1: the refusal says an explicit id tracks it here', async () => {
    const r = await start(checkout('https://github.com/jake/web.git'), 'acme/web#7');
    expect(r.envelope.ok).toBe(false);
    expect(r.text).toMatch(/explicit id/);
  });
});
