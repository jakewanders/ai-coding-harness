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
  readSharedDoc,
  workdirFor,
  writeLocal,
} from '../../src/store/workdir.js';

/** Where version `v` of doc `name` of unit `u1` in namespace `ns` lives in the store. */
const docFile = (name: string, v: string): string => `ns/units/u1/docs/${name}/${v}${path.extname(name)}`;

function setup(docs: Record<string, string>, history?: string[]) {
  const store = makeTmpDir('store');
  const rel: Record<string, string> = {};
  for (const [name, content] of Object.entries(docs)) {
    const r = docFile(name, 'v1');
    fs.mkdirSync(path.dirname(path.join(store, r)), { recursive: true });
    fs.writeFileSync(path.join(store, r), content);
    rel[name] = r;
  }
  const state = { repo: 'ns', id: 'u1', docs: rel, history } as unknown as UnitState;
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
    expect(captureDocs(workdir)).toEqual([]);
    fs.writeFileSync(path.join(workdir, 'plan.md'), 'plan v2');
    fs.writeFileSync(path.join(workdir, 'reviews/cycle-2.json'), '{"a":1}');
    expect(captureDocs(workdir)).toEqual([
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
    expect(captureDocs(workdir)).toEqual([]);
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
    fs.writeFileSync(path.join(store, docFile('plan.md', 'v1')), 'theirs');
    const r = materialize(store, workdir, state);
    expect(r.keptLocal).toEqual(['plan.md']);
    expect(fs.readFileSync(path.join(workdir, 'plan.md'), 'utf8')).toBe('mine');
  });

  it('overwrites an unedited local copy with the newer store version', () => {
    const { store, state, workdir } = setup({ 'plan.md': 'v1' });
    materialize(store, workdir, state);
    fs.writeFileSync(path.join(store, docFile('plan.md', 'v1')), 'v2');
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
    const changed = captureDocs(workdir);
    expect(changed).toHaveLength(1);
    expect(captureDocs(workdir)).toHaveLength(1); // not updated by capture
    markCaptured(workdir, changed);
    expect(captureDocs(workdir)).toEqual([]);
  });

  it('materialize refuses a doc path that escapes the store', () => {
    const { store, state, workdir } = setup({ 'plan.md': 'ok' });
    const outside = makeTmpDir('outside');
    fs.writeFileSync(path.join(outside, 'secret'), 'SECRET');
    fs.mkdirSync(path.dirname(path.join(store, docFile('source.md', 'link'))), { recursive: true });
    fs.symlinkSync(path.join(outside, 'secret'), path.join(store, docFile('source.md', 'link')));
    state.docs = {
      'requirement.md': path.relative(store, path.join(outside, 'secret')),
      'source.md': docFile('source.md', 'link'),
      'plan.md': docFile('plan.md', 'v1'),
    };
    const r = materialize(store, workdir, state);
    expect(r.rejected.sort()).toEqual(['requirement.md', 'source.md']);
    expect(r.written).toEqual(['plan.md']);
    expect(fs.existsSync(path.join(workdir, 'requirement.md'))).toBe(false);
    expect(fs.existsSync(path.join(workdir, 'source.md'))).toBe(false);
  });

  it.each(['.git/config', 'ns/units/u2/docs/plan.md/v1.md', 'other/units/u1/docs/plan.md/v1.md', 'ns/units/u1/docs/source.md/v1.md', 'ns/units/u1/docs/plan.md/.x'])(
    'both readers refuse %s, a file outside the unit\'s own docs (R57)',
    (file) => {
      const { store, state, workdir } = setup({ 'plan.md': 'ok' });
      fs.mkdirSync(path.dirname(path.join(store, file)), { recursive: true });
      fs.writeFileSync(path.join(store, file), 'SECRET');
      state.docs = { 'plan.md': file };
      expect(materialize(store, workdir, state).rejected).toEqual(['plan.md']);
      expect(readSharedDoc(store, state, 'plan.md')).toBeNull();
      expect(fs.existsSync(path.join(workdir, 'plan.md'))).toBe(false);
    },
  );

  it('materialize does not write through a symlinked doc', () => {
    const { store, state, workdir } = setup({ 'plan.md': 'v1' });
    const outside = makeTmpDir('outside');
    const target = path.join(outside, 'victim');
    fs.writeFileSync(target, 'KEEP');
    fs.symlinkSync(target, path.join(workdir, 'plan.md'));
    const r = materialize(store, workdir, state);
    expect(r.rejected).toEqual(['plan.md']);
    expect(fs.readFileSync(target, 'utf8')).toBe('KEEP');
    // symlinked reviews/ directory
    fs.rmSync(path.join(workdir, 'reviews'), { recursive: true });
    fs.symlinkSync(outside, path.join(workdir, 'reviews'));
    const s2 = setup({}).store;
    const review = docFile('reviews/cycle-1.json', 'c');
    fs.mkdirSync(path.dirname(path.join(s2, review)), { recursive: true });
    fs.writeFileSync(path.join(s2, review), '{}');
    state.docs = { 'reviews/cycle-1.json': review };
    const r2 = materialize(s2, workdir, state);
    expect(r2.rejected).toEqual(['reviews/cycle-1.json']);
    expect(fs.existsSync(path.join(outside, 'cycle-1.json'))).toBe(false);
  });

  it('captureDocs ignores symlinked docs', () => {
    const { store, state, workdir } = setup({});
    const outside = makeTmpDir('outside');
    fs.writeFileSync(path.join(outside, 'secret'), 'SECRET');
    fs.symlinkSync(path.join(outside, 'secret'), path.join(workdir, 'plan.md'));
    fs.rmSync(path.join(workdir, 'reviews'), { recursive: true });
    fs.writeFileSync(path.join(outside, 'cycle-1.json'), '{}');
    fs.symlinkSync(outside, path.join(workdir, 'reviews'));
    expect(captureDocs(workdir)).toEqual([]);
  });

  it('workdirFor rejects traversal ids', () => {
    for (const id of ['', '..', 'a/b', 'a\\b', 'a\0b', '../x']) {
      expect(() => workdirFor(process.env, 'ns', id), id).toThrow();
    }
    for (const ns of ['', '../x', 'a//b', 'a\\b', 'a/../b']) {
      expect(() => workdirFor(process.env, ns, 'u1'), ns).toThrow();
    }
    expect(() => workdirFor(process.env, 'github.com/o/r', 'ABC-1')).not.toThrow();
  });

  it('a never-materialized local file differing from the store is kept', () => {
    const { store, state, workdir } = setup({ 'plan.md': 'store' });
    fs.writeFileSync(path.join(workdir, 'plan.md'), 'local');
    const r = materialize(store, workdir, state);
    expect(r.keptLocal).toEqual(['plan.md']);
    expect(fs.readFileSync(path.join(workdir, 'plan.md'), 'utf8')).toBe('local');
  });

  it('a local file equal to the store is adopted silently', () => {
    const { store, state, workdir } = setup({ 'plan.md': 'same' });
    fs.writeFileSync(path.join(workdir, 'plan.md'), 'same');
    const r = materialize(store, workdir, state);
    expect(r.keptLocal).toEqual([]);
    expect(r.rejected).toEqual([]);
    expect(captureDocs(workdir)).toEqual([]);
  });

  it('localRoot honours HARNESS_LOCAL', () => {
    expect(localRoot({ HARNESS_LOCAL: '/x' })).toBe('/x');
    expect(localRoot({ HARNESS_HOME: '/h' })).toBe('/h/.harness/local');
  });
});

describe('workdir writes', () => {
  const past = new Date('2020-01-01T00:00:00Z');

  it('materialize writes nothing when nothing changed', () => {
    const { store, state, workdir } = setup({ 'requirement.md': 'req' }, ['2026-01-01 a']);
    materialize(store, workdir, state);
    const files = ['requirement.md', '.materialized.json', 'history.md'].map((f) => path.join(workdir, f));
    for (const f of files) fs.utimesSync(f, past, past);
    const r = materialize(store, workdir, state);
    expect(r.written).toEqual([]);
    for (const f of files) expect(fs.statSync(f).mtime.getTime()).toBe(past.getTime());
    expect(fs.readdirSync(workdir).filter((f) => f.includes('.tmp'))).toEqual([]);
  });

  it('markCaptured merges with a manifest written in between', () => {
    const { store, state, workdir } = setup({ 'requirement.md': 'req' });
    materialize(store, workdir, state);
    fs.writeFileSync(path.join(workdir, 'plan.md'), 'plan');
    const docs = captureDocs(workdir);
    // Another process updates the manifest after our capture, before our markCaptured.
    const file = path.join(workdir, '.materialized.json');
    const other = { ...JSON.parse(fs.readFileSync(file, 'utf8')), 'digest.md': 'abc' };
    fs.writeFileSync(file, JSON.stringify(other));
    markCaptured(workdir, docs);
    const m = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, string>;
    expect(Object.keys(m).sort()).toEqual(['digest.md', 'plan.md', 'requirement.md']);
  });

  it('materialize keeps manifest entries written after it started', () => {
    const { store, state, workdir } = setup({ 'requirement.md': 'req' });
    const file = path.join(workdir, '.materialized.json');
    fs.writeFileSync(file, JSON.stringify({ 'plan.md': 'abc' }));
    materialize(store, workdir, state);
    expect(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))).sort()).toEqual(['plan.md', 'requirement.md']);
  });
});

describe('materialize bytes', () => {
  it('copies doc bytes exactly, even when they are not valid utf8', () => {
    const { store, state, workdir } = setup({ 'plan.md': 'x' });
    const raw = Buffer.from([0x23, 0x20, 0xff, 0xfe, 0x0a]);
    fs.writeFileSync(path.join(store, state.docs!['plan.md']!), raw);
    materialize(store, workdir, state);
    expect(fs.readFileSync(path.join(workdir, 'plan.md')).equals(raw)).toBe(true);
  });
});
