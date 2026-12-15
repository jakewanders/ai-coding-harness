import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { dispatch, type ToolContext, type ToolResult } from '../../src/registry/tools.js';
import { EVENT_SCHEMA, EventSchema, newEventId, type HarnessEvent } from '../../src/store/events.js';
import { indexPath } from '../../src/store/index.js';
import { isSafeNamespace } from '../../src/store/local.js';
import { eventsDir, readEvents, storeHead } from '../../src/store/log.js';
import { canonicalNamespace, localRoot, repoNamespace } from '../../src/store/paths.js';
import { replayUnit } from '../../src/store/replay.js';
import { readSharedDoc } from '../../src/store/workdir.js';
import { loadUnit, namespaceFor } from '../../src/store/units.js';
import { digestTool } from '../../src/tools/digest.js';
import { execTool } from '../../src/tools/exec.js';
import { ledgerTool } from '../../src/tools/ledger.js';
import { recallTool } from '../../src/tools/recall.js';
import { systemTool } from '../../src/tools/system.js';
import { unitTool } from '../../src/tools/unit.js';
import { makeCtx } from '../helpers/ctx.js';
import { makeRepo, runGit } from '../helpers/git.js';
import { appendEvents } from '../helpers/store.js';
import { makeTmpDir } from '../helpers/tmp.js';
import { T0, bob } from '../helpers/world.js';

/** A checkout whose origin is `remote` (only added, never contacted), with its own local root. */
function checkout(remote: string): ToolContext {
  const cwd = makeRepo({ 'README.md': 'x\n' }, { remote });
  const env = { ...process.env, HARNESS_LOCAL: path.join(makeTmpDir('ns-safety-machine'), 'local') };
  return makeCtx({ cwd, env });
}

const call = (ctx: ToolContext, tool: Parameters<typeof dispatch>[0], params: Record<string, unknown>): Promise<ToolResult> =>
  dispatch(tool, params, ctx);

/** Every path and every byte committed to the store, plus everything under the local root. */
function everythingWritten(ctx: ToolContext): string {
  const files = runGit(['ls-files'], ctx.vault);
  const contents = runGit(['log', '-p', '--all', '--format=%H %s'], ctx.vault);
  const walk = (dir: string): string[] =>
    fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => [e.name, ...(e.isDirectory() ? walk(path.join(dir, e.name)) : [])]) : [];
  return [files, contents, ...walk(localRoot(ctx.env))].join('\n');
}

describe('secrets in remote urls never reach the store (issue 1, R54)', () => {
  const SECRET = 'fakesecret9';
  const shapes = [
    'https://tok/en-fakesecret9@host.test/o/r',
    'ext::sh -c helper --token=fakesecret9 https://host.test/o/r',
    'https://proxy.test/https:%2F%2Fuser:fakesecret9%40mirror/o/r',
    // Fix round 1 (I1): encoded more than once, and a query or fragment that is only there once decoded.
    'https://proxy.test/https:%252F%252Fuser:fakesecret9%2540mirror/o/r',
    'https://proxy.test/https:%25252F%25252Fuser:fakesecret9%252540mirror/o/r',
    'https://host.test/o/r%3Ftoken%3Dfakesecret9',
    'https://host.test/o/r%253Ftoken%253Dfakesecret9',
    'https://host.test/o/r%23tok%3Dfakesecret9',
    'git@host.test:o/r%3Ftoken=fakesecret9',
    'ssh://git@host.test/o/r%23tok=fakesecret9',
    'https://fakesecret9/@host.test/o/r',
    // Fix round 2 (R71): a malformed escape anywhere must not switch off decoding of the others.
    'https://host.test/o/r%3Ftoken%3Dfakesecret9%',
    'https://proxy.test/https:%2F%2Fuser:50%off-fakesecret9%40mirror/o/r',
    'https://host.test/o/r%ZZ%253Ftoken%253Dfakesecret9',
    'git@host.test:o/r%3Ftoken=fakesecret9%zz',
    'https://host.test/o/r%E0%A4%A%3Ftoken%3Dfakesecret9',
  ];

  it.each(shapes.flatMap((url) => [[url, 'with text'], [url, 'without text']]))('%s, %s', async (url, how) => {
    const ctx = checkout(url);
    expect(namespaceFor(ctx.cwd)).toMatch(/^local\//);
    const outputs: ToolResult[] = [];
    const start = await call(ctx, unitTool, { action: 'start', source: 'ticket', ref: 'SEC-1', ...(how === 'with text' ? { text: 'x' } : {}) });
    expect(start.envelope.ok, start.text).toBe(true);
    outputs.push(start);
    outputs.push(await call(ctx, ledgerTool, { action: 'add', kind: 'ask', text: 'keep it' }));
    outputs.push(await call(ctx, unitTool, { action: 'brief', id: 'SEC-1', stage: 'define' }));
    outputs.push(await call(ctx, systemTool, { action: 'doctor' }));
    for (const r of outputs) expect(r.text + JSON.stringify(r.envelope)).not.toContain(SECRET);
    expect(everythingWritten(ctx)).not.toContain(SECRET);
  });

  it('doctor never prints a credential of the store remote', async () => {
    const ctx = checkout('https://github.com/acme/web.git');
    await call(ctx, unitTool, { action: 'start', source: 'ticket', ref: 'SEC-2' });
    runGit(['remote', 'add', 'origin', `https://user:${SECRET}@host.test/team.git`], ctx.vault);
    const r = await call(ctx, systemTool, { action: 'doctor' });
    expect(r.text).toContain('host.test');
    expect(r.text + JSON.stringify(r.envelope)).not.toContain(SECRET);
  });
});

describe('typed namespaces take the derived form (issue 2, R55)', () => {
  const rows: Array<[string, string]> = [
    ['https://dev.azure.com/org/project/_git/repo', 'dev.azure.com/org/project/_git/repo'],
    ['https://dev.azure.com/org/My%20P/_git/repo', 'dev.azure.com/org/My%20P/_git/repo'],
    ['https://example.test/My%20Project/web', 'example.test/My%20Project/web'],
    ['https://example.test/My%20Project/web', 'example.test/My Project/web'],
    ['https://github.com/Acme/Web.git', 'github.com/Acme/Web'], // harness-lint: allow
  ];

  it.each(rows)('%s: canonical(%j) is the derived namespace', (url, typed) => {
    expect(canonicalNamespace(typed)).toBe(repoNamespace(url, 'dir'));
  });

  it.each(rows)('%s: the repos key %j configures the repo', async (url, typed) => {
    fs.writeFileSync(process.env.HARNESS_CONFIG!, `repos:\n  ${typed}:\n    commands:\n      check: echo CONFIGURED\n`);
    const ctx = checkout(url);
    await call(ctx, unitTool, { action: 'start', source: 'ticket', ref: 'CFG-1' });
    const r = await call(ctx, execTool, { action: 'commands', id: 'CFG-1' });
    expect(r.text).toContain('CONFIGURED');
  });

  it.each(rows)('%s: ledger and recall take %j', async (url, typed) => {
    const ctx = checkout(url);
    await call(ctx, unitTool, { action: 'start', source: 'ticket', ref: 'CFG-2' });
    expect((await call(ctx, ledgerTool, { action: 'add', repo: typed, kind: 'ask', text: 'x' })).envelope.ok).toBe(true);
    const list = await call(ctx, ledgerTool, { action: 'list' });
    expect((list.envelope.data as { entries: unknown[] }).entries).toHaveLength(1);
    await call(ctx, digestTool, { action: 'write', id: 'CFG-2', summary: 'zebra migration', decisions: [] });
    const hits = await call(ctx, recallTool, { action: 'search', query: 'zebra', repo: typed });
    expect((hits.envelope.data as { hits: unknown[] }).hits).toHaveLength(1);
  });

  it('doctor notes an old spelling with the namespace it is read as', async () => {
    fs.writeFileSync(process.env.HARNESS_CONFIG!, 'repos:\n  dev.azure.com/org/project/_git/repo:\n    base_branch: main\n');
    const ctx = checkout('https://dev.azure.com/org/project/_git/repo');
    const r = await call(ctx, systemTool, { action: 'doctor' });
    expect(r.text).toContain('read as dev.azure.com/org/project/repo');
  });

  it('two spellings of one repo in one layer are an error', () => {
    fs.writeFileSync(process.env.HARNESS_CONFIG!, 'repos:\n  example.test/My Project/web: {}\n  example.test/My%20Project/web: {}\n');
    const ctx = checkout('https://example.test/My%20Project/web');
    expect(ctx.config.errors.map((e) => e.message).join('\n')).toMatch(/same repo/);
  });

  it.each(['.git/hooks', 'example.test', 'a//b', 'x/.GIT', 'x/../y'])('a key that cannot be a namespace (%j) shows up in doctor', async (key) => {
    fs.writeFileSync(process.env.HARNESS_CONFIG!, `repos:\n  ${JSON.stringify(key)}: {}\n`);
    const ctx = checkout('https://github.com/acme/web.git');
    expect(ctx.config.errors).toHaveLength(1);
    const r = await call(ctx, systemTool, { action: 'doctor' });
    expect(r.text).toContain('not a repo namespace');
  });

  it('a ticket rule whose repo cannot be a namespace is an error for its layer', () => {
    fs.writeFileSync(process.env.HARNESS_CONFIG!, "tickets:\n  - { pattern: '^ABC-', repo: '.git/hooks' }\n");
    const ctx = checkout('https://github.com/acme/web.git');
    expect(ctx.config.errors).toEqual([expect.objectContaining({ path: 'tickets.0.repo', message: expect.stringMatching(/not a repo namespace/) })]);
  });

  it('is idempotent on local namespaces', () => {
    for (const ns of ['local/my-repo', 'local/0a1b2c3d/my-repo-abc123', 'local/repo-ffffff']) expect(canonicalNamespace(ns)).toBe(ns);
  });
});

describe('recall finds digests by their shape (issue 3, R56)', () => {
  const origins = [
    'https://github.com/acme/Units.git',
    'https://github.com/Units/web.git',
    'https://dev.azure.com/org/Units/_git/web',
    'https://github.com/acme/web.git',
    'https://github.com/acme/units.git',
    'https://github.com/units/units.git',
  ];

  it.each(origins)('%s', async (url) => {
    const ctx = checkout(url);
    await call(ctx, unitTool, { action: 'start', source: 'ticket', ref: 'REC-1' });
    await call(ctx, digestTool, { action: 'write', id: 'REC-1', summary: 'zebra migration', decisions: [] });
    const r = await call(ctx, recallTool, { action: 'search', query: 'zebra' });
    const hits = (r.envelope.data as { hits: Array<{ id: string; repo: string }> }).hits;
    expect(hits.map((h) => [h.id, h.repo])).toEqual([['REC-1', namespaceFor(ctx.cwd)]]);
  });

  it('rebuilds a cache written by an older version', async () => {
    const ctx = checkout('https://github.com/acme/Units.git');
    await call(ctx, unitTool, { action: 'start', source: 'ticket', ref: 'REC-2' });
    await call(ctx, digestTool, { action: 'write', id: 'REC-2', summary: 'zebra migration', decisions: [] });
    const file = indexPath(ctx.env);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ schema: 1, store: path.resolve(ctx.vault), head: storeHead(ctx.vault), entries: [] }));
    const r = await call(ctx, recallTool, { action: 'search', query: 'zebra' });
    expect((r.envelope.data as { hits: unknown[] }).hits).toHaveLength(1);
  });
});

describe('the store .git and foreign doc paths (issue 5, R57)', () => {
  it.each(['.git', '.git/hooks', '.GIT', 'x/.git', 'x/.Git/y', 'example.test/.git/web', '.git%2Fhooks/x'])('ledger add refuses repo %j and creates nothing', async (repo) => {
    const ctx = checkout('https://github.com/acme/web.git');
    await call(ctx, unitTool, { action: 'start', source: 'ticket', ref: 'LED-1' });
    const head = runGit(['rev-parse', 'HEAD'], ctx.vault);
    const before = fs.readdirSync(path.join(ctx.vault, '.git'), { recursive: true }).length;
    const r = await call(ctx, ledgerTool, { action: 'add', repo, kind: 'ask', text: 'x' });
    expect(r.envelope.ok).toBe(false);
    expect(r.envelope.summary).toMatch(/not a repo namespace/);
    expect(fs.existsSync(path.join(ctx.vault, '.git', 'hooks', 'ledger'))).toBe(false);
    expect(fs.existsSync(path.join(ctx.vault, '.git', 'ledger'))).toBe(false);
    expect(fs.readdirSync(path.join(ctx.vault, '.git'), { recursive: true }).length).toBe(before);
    expect(runGit(['rev-parse', 'HEAD'], ctx.vault)).toBe(head);
    expect(runGit(['status', '--porcelain', '--untracked-files=all'], ctx.vault)).toBe('');
  });

  it('a normal ledger add still works', async () => {
    const ctx = checkout('https://github.com/acme/web.git');
    const r = await call(ctx, ledgerTool, { action: 'add', repo: 'github.com/acme/other', kind: 'ask', text: 'x' });
    expect(r.envelope.ok, r.text).toBe(true);
  });

  it.each(['.git', 'a/.git/b', 'a/.GIT', 'a/.hidden', 'a/b c', 'a/café', 'a//b', 'a/./b', 'a/../b', '', 'a\\b'])('isSafeNamespace refuses %j', (ns) => {
    expect(isSafeNamespace(ns)).toBe(false);
  });

  const injectDoc = (ctx: ToolContext, unit: string, file: string): HarnessEvent => {
    const at = new Date(T0 + 1000);
    const ev: HarnessEvent = { schema: EVENT_SCHEMA, id: newEventId(at, bob), repo: namespaceFor(ctx.cwd), unit, type: 'doc.written', at: at.toISOString(), actor: bob, data: { name: 'source.md', file } };
    appendEvents(ctx.vault, [ev]);
    return ev;
  };

  it('a doc.written pointing into .git is skipped and reported, and never read', async () => {
    const ctx = checkout('https://github.com/acme/web.git');
    await call(ctx, unitTool, { action: 'start', source: 'ticket', ref: 'DOC-1', text: 'mine' });
    runGit(['remote', 'add', 'origin', 'https://user:fakesecret9@host.test/team.git'], ctx.vault);
    const ev = injectDoc(ctx, 'DOC-1', '.git/config');
    const r = await call(ctx, unitTool, { action: 'brief', id: 'DOC-1', stage: 'define' });
    expect(r.text).not.toContain('fakesecret9');
    const unit = loadUnit(ctx, 'DOC-1', { materialize: false })!;
    expect(unit.notes?.skipped.map((s) => s.ref)).toContain(ev.id);
    expect(fs.readFileSync(path.join(loadUnit(ctx, 'DOC-1')!.dir, 'source.md'), 'utf8')).toBe('mine');
  });

  it("a doc.written pointing at another unit's docs is skipped", async () => {
    const ctx = checkout('https://github.com/acme/web.git');
    await call(ctx, unitTool, { action: 'start', source: 'ticket', ref: 'DOC-2', text: 'mine' });
    const other = await call({ ...ctx, actor: bob }, unitTool, { action: 'start', source: 'ticket', ref: 'DOC-3', text: 'theirs' });
    expect(other.envelope.ok, other.text).toBe(true);
    const theirs = loadUnit(ctx, 'DOC-3', { materialize: false })!.state.docs!['source.md']!;
    const ev = injectDoc(ctx, 'DOC-2', theirs);
    const unit = loadUnit(ctx, 'DOC-2')!;
    expect(unit.notes?.skipped.map((s) => s.ref)).toContain(ev.id);
    expect(fs.readFileSync(path.join(unit.dir, 'source.md'), 'utf8')).toBe('mine');
  });
});

describe('namespace rows from EI1 and EI2 (R58)', () => {
  it.each([
    'https://example.test/o/r.git?token=s3cr3t',
    'https://example.test/serve.git?repo=a',
    'git@example.test:o/r.git?x=1',
  ])('a url with a query (%s) has no remote namespace', (url) => {
    expect(repoNamespace(url, 'dir')).toBe('local/dir');
  });

  it('keeps the user of a home-relative ssh path', () => {
    // R72: the home is `~` and 8 hex of the lowercased user, no longer the user's slug.
    const tilde = (user: string) => `~${createHash('sha256').update(user.toLowerCase()).digest('hex').slice(0, 8)}`;
    expect(repoNamespace('alice@host.test:~/repos/web', 'dir')).toBe(`host.test/${tilde('alice')}/repos/web`);
    expect(repoNamespace('ssh://alice@host.test/~/repos/web', 'dir')).toBe(`host.test/${tilde('alice')}/repos/web`);
    expect(repoNamespace('bob@host.test:~/repos/web', 'dir')).toBe(`host.test/${tilde('bob')}/repos/web`);
    expect(repoNamespace('host.test:~/repos/web', 'dir')).toBe('local/dir');
  });

  it.each([
    'https://dev.azure.com/org/project/_git/_full/repo',
    'https://dev.azure.com/org/project/_git/_optimized/repo',
    'https://org.visualstudio.com/project/_git/_full/repo',
    'ssh://org@org.visualstudio.com:22/project/_ssh/repo',
    'ssh://org@org.visualstudio.com:22/DefaultCollection/project/_ssh/repo',
  ])('%s is the canonical azure namespace', (url) => {
    expect(repoNamespace(url, 'dir')).toBe('dev.azure.com/org/project/repo');
  });

  it('one email in any case gives one personal namespace', () => {
    const repo = makeRepo({ a: '1' });
    expect(namespaceFor(repo, { personalEmail: 'Ada@Example.COM' })).toBe(namespaceFor(repo, { personalEmail: 'ada@example.com' }));
  });
});

describe('fix round 1: symlinked docs and forged streams', () => {
  /**
   * A teammate's commit, made in their own clone of the store and pulled in: a symlink at unit `unit`'s own,
   * valid doc path pointing at `target` (relative to the store root), plus the doc.written event naming it.
   */
  function pullSymlinkFromClone(ctx: ToolContext, unit: string, target: string): string {
    const ns = namespaceFor(ctx.cwd);
    const clone = makeTmpDir('ns-safety-clone');
    runGit(['clone', '-q', ctx.vault, clone], clone);
    const at = new Date(T0 + 1000);
    const id = newEventId(at, bob);
    const rel = `${ns}/units/${unit}/docs/source.md/${id}.md`;
    const depth = rel.split('/').length - 1;
    fs.mkdirSync(path.dirname(path.join(clone, rel)), { recursive: true });
    fs.symlinkSync(`${'../'.repeat(depth)}${target}`, path.join(clone, rel));
    const ev: HarnessEvent = { schema: EVENT_SCHEMA, id, repo: ns, unit, type: 'doc.written', at: at.toISOString(), actor: bob, data: { name: 'source.md', file: rel } };
    fs.mkdirSync(path.join(clone, ns, 'units', unit, 'events'), { recursive: true });
    fs.writeFileSync(path.join(clone, ns, 'units', unit, 'events', `${id}.json`), JSON.stringify(ev, null, 2) + '\n');
    runGit(['add', '-A'], clone);
    runGit(['commit', '-q', '-m', 'teammate'], clone);
    runGit(['pull', '-q', '--ff-only', clone, 'HEAD'], ctx.vault);
    expect(fs.lstatSync(path.join(ctx.vault, rel)).isSymbolicLink()).toBe(true);
    return rel;
  }

  it('a committed symlink at an own doc path to the store .git/config is never read', async () => {
    const ctx = checkout('https://github.com/acme/web.git');
    await call(ctx, unitTool, { action: 'start', source: 'ticket', ref: 'SYM-1', text: 'mine' });
    runGit(['remote', 'add', 'origin', 'https://user:fakesecret9@host.test/team.git'], ctx.vault);
    pullSymlinkFromClone(ctx, 'SYM-1', '.git/config');
    const brief = await call(ctx, unitTool, { action: 'brief', id: 'SYM-1', stage: 'define' });
    expect(brief.text + JSON.stringify(brief.envelope)).not.toContain('fakesecret9');
    const unit = loadUnit(ctx, 'SYM-1')!;
    expect(unit.notes?.rejected).toContain('source.md');
    expect(readSharedDoc(ctx.vault, unit.state, 'source.md')).toBeNull();
    expect(fs.readFileSync(path.join(unit.dir, 'source.md'), 'utf8')).toBe('mine');
  });

  it("a committed symlink at an own doc path to another unit's doc is never read", async () => {
    const ctx = checkout('https://github.com/acme/web.git');
    await call(ctx, unitTool, { action: 'start', source: 'ticket', ref: 'SYM-2', text: 'mine' });
    const other = await call({ ...ctx, actor: bob }, unitTool, { action: 'start', source: 'ticket', ref: 'SYM-3', text: 'theirs' });
    expect(other.envelope.ok, other.text).toBe(true);
    const theirs = loadUnit(ctx, 'SYM-3', { materialize: false })!.state.docs!['source.md']!;
    pullSymlinkFromClone(ctx, 'SYM-2', theirs);
    const unit = loadUnit(ctx, 'SYM-2')!;
    expect(unit.notes?.rejected).toContain('source.md');
    expect(readSharedDoc(ctx.vault, unit.state, 'source.md')).toBeNull();
    expect(fs.readFileSync(path.join(unit.dir, 'source.md'), 'utf8')).toBe('mine');
  });

  it('an event whose repo is not a safe namespace fails the event schema (R69)', () => {
    const at = new Date(T0);
    const base = { schema: EVENT_SCHEMA, id: newEventId(at, bob), unit: 'U-1', type: 'history.note', at: at.toISOString(), actor: bob, data: { text: 'x' } };
    expect(EventSchema.safeParse({ ...base, repo: 'github.com/acme/web' }).success).toBe(true);
    for (const repo of ['.git', 'a/.git/b', 'a/b c', '../x']) expect(EventSchema.safeParse({ ...base, repo }).success, repo).toBe(false);
  });

  it('a forged stream naming another namespace cannot point docs at it (R69)', async () => {
    const theirsCtx = checkout('https://github.com/acme/other.git');
    const started = await call({ ...theirsCtx, actor: bob }, unitTool, { action: 'start', source: 'ticket', ref: 'FRG-1', text: 'theirs' });
    expect(started.envelope.ok, started.text).toBe(true);
    const other = namespaceFor(theirsCtx.cwd);
    const theirs = loadUnit({ ...theirsCtx, actor: bob }, 'FRG-1', { materialize: false })!.state.docs!['source.md']!;

    const ctx = checkout('https://github.com/acme/web.git');
    expect(ctx.vault).toBe(theirsCtx.vault);
    const mine = namespaceFor(ctx.cwd);
    const at = new Date(T0 + 1000);
    const forged = (type: HarnessEvent['type'], data: unknown, n: number): HarnessEvent => ({
      schema: EVENT_SCHEMA, id: newEventId(new Date(at.getTime() + n), bob), repo: other, unit: 'FRG-1', type, at: new Date(at.getTime() + n).toISOString(), actor: bob, data,
    });
    const created = { source: { kind: 'ticket', ref: 'FRG-1', pinned: false }, mode: 'thorough', base_branch: 'main', tracked: true, kind: 'unknown' };
    const events = [forged('unit.created', created, 0), forged('doc.written', { name: 'source.md', file: theirs }, 1)];
    // Committed under MY namespace's path, while the events name the other one.
    for (const ev of events) {
      const file = path.join(eventsDir(ctx.vault, mine, 'FRG-1'), `${ev.id}.json`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(ev, null, 2) + '\n');
    }
    runGit(['add', '-A'], ctx.vault);
    runGit(['commit', '-q', '-m', 'forged'], ctx.vault);

    const read = readEvents(ctx.vault, eventsDir(ctx.vault, mine, 'FRG-1')).events;
    const replayed = replayUnit(read, { repo: mine, unit: 'FRG-1' });
    expect(replayed.state).toBeNull();
    expect(replayed.skipped.map((s) => s.id)).toEqual(events.map((e) => e.id));
    expect(loadUnit(ctx, 'FRG-1')).toBeNull();
    const brief = await call(ctx, unitTool, { action: 'brief', id: 'FRG-1', stage: 'define' });
    expect(brief.text).not.toContain('theirs');
  });
});
