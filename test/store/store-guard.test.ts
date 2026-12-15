import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { EVENT_SCHEMA, newEventId, type HarnessEvent } from '../../src/store/events.js';
import { ensureStore } from '../../src/store/log.js';
import { appendEvents } from '../helpers/store.js';
import { dispatch } from '../../src/registry/tools.js';
import { unitTool } from '../../src/tools/unit.js';
import { makeCtx } from '../helpers/ctx.js';
import { makeTeam, teamGit } from '../helpers/team.js';
import { makeTmpDir } from '../helpers/tmp.js';

// R76: a mis-set HARNESS_VAULT that points at a project repo must never lose the user's work.

const actor = { email: 'a@x.io', name: 'Ada', agent: 's1', machine: 'm1' };
const ev = (): HarnessEvent => {
  const at = new Date('2026-12-14T10:00:00.000Z');
  return { schema: EVENT_SCHEMA, id: newEventId(at, actor), repo: 'github.com/acme/app', unit: 'U-1', type: 'history.note', at: at.toISOString(), actor, data: { text: 'x' } };
};
const commit = (p: string, ...args: string[]) => teamGit(p, '-c', 'user.name=u', '-c', 'user.email=u@x', 'commit', '-q', ...args);
const read = (p: string, f: string) => fs.readFileSync(path.join(p, f), 'utf8');

function project(): string {
  const p = makeTmpDir('proj');
  teamGit(p, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(p, 'app.txt'), 'v1\n');
  teamGit(p, 'add', 'app.txt');
  commit(p, '-m', 'c1');
  return p;
}

/** A project repo that already carries harness-team.yaml, as an earlier mis-set write left it. */
function projectWithTeamFile(): string {
  const p = project();
  fs.writeFileSync(path.join(p, 'harness-team.yaml'), 'schema: 1\nname: null\n');
  teamGit(p, 'add', 'harness-team.yaml');
  commit(p, '-m', 'stray');
  fs.writeFileSync(path.join(p, 'app.txt'), 'v2\n');
  commit(p, '-am', 'c2');
  return p;
}

describe('a write to something that is not a team store', () => {
  it('ensureStore refuses a git repository with commits and no harness-team.yaml, touching nothing', () => {
    const p = project();
    fs.writeFileSync(path.join(p, 'app.txt'), 'UNSAVED WORK\n');
    const head = teamGit(p, 'rev-parse', 'HEAD');
    expect(() => ensureStore(p)).toThrow(/not a team store/);
    expect(teamGit(p, 'rev-parse', 'HEAD')).toBe(head);
    expect(fs.existsSync(path.join(p, 'harness-team.yaml'))).toBe(false);
    expect(read(p, 'app.txt')).toBe('UNSAVED WORK\n');
  });

  it('a write refuses a folder inside a repository, and one with no harness-team.yaml', () => {
    const p = project();
    const sub = path.join(p, 'sub');
    fs.mkdirSync(sub);
    expect(() => appendEvents(sub, [ev()])).toThrow(/not a team store/);
    expect(() => appendEvents(p, [ev()])).toThrow(/not a team store/);
    expect(teamGit(p, 'status', '--porcelain')).toBe(''); // an empty folder: nothing else was written
    expect(fs.readdirSync(sub)).toEqual([]);
    expect(fs.existsSync(path.join(p, 'harness-team.yaml'))).toBe(false);
  });

  it('keeps uncommitted work on a detached HEAD (review probe p7b)', () => {
    const p = projectWithTeamFile();
    teamGit(p, 'checkout', '-q', '--detach', 'HEAD~1');
    fs.writeFileSync(path.join(p, 'app.txt'), 'UNSAVED WORK\n');
    fs.writeFileSync(path.join(p, 'new.txt'), 'untracked\n');
    expect(() => appendEvents(p, [ev()])).toThrow(/detached/);
    expect(teamGit(p, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD');
    expect(read(p, 'app.txt')).toBe('UNSAVED WORK\n');
    expect(read(p, 'new.txt')).toBe('untracked\n');
  });

  it('keeps a staged conflict resolution in a rebase harness did not start (review probe p7)', () => {
    const p = projectWithTeamFile();
    teamGit(p, 'switch', '-q', '-c', 'feat', 'HEAD~1');
    fs.writeFileSync(path.join(p, 'app.txt'), 'feat\n');
    commit(p, '-am', 'f');
    try {
      teamGit(p, '-c', 'user.name=u', '-c', 'user.email=u@x', 'rebase', '-q', 'main');
    } catch {
      // the conflict stops it, as intended
    }
    expect(fs.existsSync(path.join(p, '.git', 'rebase-merge'))).toBe(true);
    fs.writeFileSync(path.join(p, 'app.txt'), 'MY CAREFUL RESOLUTION\n');
    teamGit(p, 'add', 'app.txt');
    expect(() => appendEvents(p, [ev()])).toThrow(/rebase .*not started by harness|harness did not start/);
    expect(fs.existsSync(path.join(p, '.git', 'rebase-merge'))).toBe(true);
    expect(read(p, 'app.txt')).toBe('MY CAREFUL RESOLUTION\n');
    expect(teamGit(p, 'diff', '--cached', '--name-only')).toBe('app.txt');
  });
});

describe('a mis-set vault inside a git work tree (unit-store write path)', () => {
  const start = (vault: string) => dispatch(unitTool, { action: 'start', source: 'text', text: 'add an export button', id: 'G-1' }, makeCtx({ vault }));

  it('a folder inside a project repo is refused, and no nested repo is made', async () => {
    const p = project();
    const vault = path.join(p, 'vault');
    const r = await start(vault);
    expect(r.envelope.ok, r.text).toBe(false);
    expect(r.text).toMatch(/not a team store/);
    expect(fs.existsSync(vault)).toBe(false);
    expect(teamGit(p, 'status', '--porcelain')).toBe('');
  });

  it('a folder inside a team store is refused too', async () => {
    const { machines: [m] } = makeTeam(1);
    const vault = path.join(m!, 'github.com');
    const r = await start(vault);
    expect(r.envelope.ok, r.text).toBe(false);
    expect(r.text).toMatch(/not a team store/);
    expect(teamGit(m!, 'status', '--porcelain')).toBe('');
  });

  it('a folder the enclosing repo ignores (a dotfiles home) is still a fine place for a new store', async () => {
    const p = project();
    fs.writeFileSync(path.join(p, '.gitignore'), '.harness/\n');
    teamGit(p, 'add', '.gitignore');
    commit(p, '-m', 'ignore');
    const vault = path.join(p, '.harness', 'team');
    const r = await start(vault);
    expect(r.envelope.ok, r.text).toBe(true);
    expect(fs.existsSync(path.join(vault, '.git'))).toBe(true);
    expect(teamGit(p, 'status', '--porcelain')).toBe('');
  });
});
