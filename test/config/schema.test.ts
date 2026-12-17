import { describe, expect, it } from 'vitest';
import { CapabilitiesSchema } from '../../src/config/schema.js';

describe('capabilities.worktree_dir', () => {
  it('accepts paths relative to the repo root', () => {
    for (const p of ['.worktrees', 'worktrees', '../wt', 'tmp/wt']) {
      expect(CapabilitiesSchema.safeParse({ worktree_dir: p }).success, p).toBe(true);
    }
  });

  it('rejects absolute, home-relative and empty paths', () => {
    for (const p of ['/tmp/wt', '~/wt', 'C:\\wt', '']) {
      expect(CapabilitiesSchema.safeParse({ worktree_dir: p }).success, p).toBe(false);
    }
  });
});
