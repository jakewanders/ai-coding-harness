import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTmpDir } from '../helpers/tmp.js';
import type { UnitState } from '../../src/store/state.js';
import { localRoot } from '../../src/store/paths.js';
import {
  SHARED_DOCS,
  captureDocs,
  isSharedDoc,
  markCaptured,
  materialize,
  readLocal,
  workdirFor,
  writeLocal,
} from '../../src/store/workdir.js';

function setup(docs: Record<string, string>, history?: string[]) {
  const store = makeTmpDir('store');
  const rel: Record<string, string> = {};
  for (const [name, content] of Object.entries(docs)) {
    const r = `docs/v1/${name}`;
    fs.mkdirSync(path.dirname(path.join(store, r)), { recursive: true });
    fs.writeFileSync(path.join(store, r), content);
    rel[name] = r;
  }
  const state = { docs: rel, history } as unknown as UnitState;
  const workdir = workdirFor(process.env, 'ns', 'u1');
  return { store, state, workdir };
}

describe('workdir', () => {
  it('materialize writes the latest version of each doc', () => {
    const { store, state, workdir } = setup({ 'requirement.md': 'req', 'reviews/cycle-1.json': '{}' });
    const r = materialize(store, workdir, state);
    expect(fs.readFileSync(path.join(workdir, 'requirement.md'), 'utf8')).toBe('req');
    expect(fs.readFileSync(path.join(workdir, 'reviews/cycle-1.json'), 'utf8')).toBe('{}');
    expect(r.written.sort()).toEqual(['requirement.md', 'reviews/cycle-1.json']);
    expect(r.keptLocal).toEqual([]);
    expect(fs.existsSync(path.join(workdir, 'drafts'))).toBe(true);
  });

  it('captureDocs returns only changed shared docs', () => {
    const { store, state, workdir } = setup({ 'requirement.md': 'req', 'plan.md': 'plan' });
    materialize(store, workdir, state);
    expect(captureDocs(store, workdir, state)).toEqual([]);
    fs.writeFileSync(path.join(workdir, 'plan.md'), 'plan v2');
    fs.writeFileSync(path.join(workdir, 'reviews/cycle-2.json'), '{"a":1}');
    expect(captureDocs(store, workdir, state)).toEqual([
      { name: 'plan.md', content: 'plan v2' },
      { name: 'reviews/cycle-2.json', content: '{"a":1}' },
    ]);
  });

  it('captureDocs ignores drafts and pr-body.md', () => {
    const { store, state, workdir } = setup({ 'requirement.md': 'req' });
    materialize(store, workdir, state);
    for (const f of ['pr-body.md', 'replies.md', 'aftercare.md', 'drafts/a.md', 'runs/r.json', 'local.json']) {
      fs.writeFileSync(path.join(workdir, f), 'x');
    }
    expect(captureDocs(store, workdir, state)).toEqual([]);
    expect(isSharedDoc('pr-body.md')).toBe(false);
    expect(SHARED_DOCS).toContain('digest.md');
  });

  it('local.json round-trips worktree home-relative', () => {
    const { workdir } = setup({});
    const home = process.env.HARNESS_HOME as string;
    writeLocal(workdir, { worktree: path.join(home, 'wt', 'x') });
    expect(JSON.parse(fs.readFileSync(path.join(workdir, 'local.json'), 'utf8')).worktree).toBe('~/wt/x');
    expect(readLocal(workdir).worktree).toBe(path.join(home, 'wt', 'x'));
    expect(readLocal(path.join(workdir, 'nope')).worktree).toBeNull();
  });

  it('materialize never clobbers a local uncaptured edit', () => {
    const { store, state, workdir } = setup({ 'plan.md': 'v1' });
    materialize(store, workdir, state);
    fs.writeFileSync(path.join(workdir, 'plan.md'), 'mine');
    fs.writeFileSync(path.join(store, 'docs/v1/plan.md'), 'theirs');
    const r = materialize(store, workdir, state);
    expect(r.keptLocal).toEqual(['plan.md']);
    expect(fs.readFileSync(path.join(workdir, 'plan.md'), 'utf8')).toBe('mine');
  });

  it('overwrites an unedited local copy with the newer store version', () => {
    const { store, state, workdir } = setup({ 'plan.md': 'v1' });
    materialize(store, workdir, state);
    fs.writeFileSync(path.join(store, 'docs/v1/plan.md'), 'v2');
    expect(materialize(store, workdir, state).written).toEqual(['plan.md']);
    expect(fs.readFileSync(path.join(workdir, 'plan.md'), 'utf8')).toBe('v2');
  });

  it('history.md is written from state.history', () => {
    const { store, state, workdir } = setup({}, ['2026-01-01T00:00:00Z a', '2026-01-02T00:00:00Z b']);
    materialize(store, workdir, state);
    expect(fs.readFileSync(path.join(workdir, 'history.md'), 'utf8')).toBe(
      '- 2026-01-01T00:00:00Z a\n- 2026-01-02T00:00:00Z b\n',
    );
  });

  it('markCaptured makes captureDocs quiet for that content', () => {
    const { store, state, workdir } = setup({ 'plan.md': 'v1' });
    materialize(store, workdir, state);
    fs.writeFileSync(path.join(workdir, 'plan.md'), 'v2');
    const changed = captureDocs(store, workdir, state);
    expect(changed).toHaveLength(1);
    expect(captureDocs(store, workdir, state)).toHaveLength(1); // not updated by capture
    markCaptured(workdir, changed);
    expect(captureDocs(store, workdir, state)).toEqual([]);
  });

  it('localRoot honours HARNESS_LOCAL', () => {
    expect(localRoot({ HARNESS_LOCAL: '/x' })).toBe('/x');
    expect(localRoot({ HARNESS_HOME: '/h' })).toBe('/h/.harness/local');
  });
});
