import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { eventsDir, readEvents } from '../../src/store/log.js';
import { captureDocs } from '../../src/store/workdir.js';
import {
  ScreenError,
  actorOf,
  createUnit,
  listUnitIds,
  loadUnit,
  namespaceFor,
  record,
  recordLedger,
  type UnitCreatedData,
} from '../../src/store/unit-store.js';
import { makeCtx } from '../helpers/ctx.js';
import { makeRepo, runGit } from '../helpers/git.js';
import { makeTmpDir } from '../helpers/tmp.js';
import { localDirSegment } from '../../src/store/paths.js';

const created: UnitCreatedData = {
  source: { kind: 'ticket', ref: 'SIT-42', pinned: true },
  mode: 'standard',
  base_branch: 'main',
  tracked: true,
  kind: 'feature',
};
const PEM_LINE = '-----BEGIN RSA PRIVATE KEY-----';

function commits(root: string): number {
  return Number(runGit(['rev-list', '--count', 'HEAD'], root));
}

function setup() {
  const ctx = makeCtx();
  const ns = namespaceFor(ctx.cwd);
  const u = createUnit(ctx, ns, 'SIT-42', created, '# Ticket\n\nDo the thing.\n');
  return { ctx, ns, u };
}

describe('unit store', () => {
  it('createUnit then loadUnit round-trips', () => {
    const { ctx, ns, u } = setup();
    expect(u.ns).toBe(ns);
    expect(u.state.id).toBe('SIT-42');
    expect(u.state.created_by).toEqual({ email: 'harness@example.test', name: 'Harness Test' });
    const again = loadUnit(ctx, 'SIT-42')!;
    expect(again.state).toEqual(u.state);
    expect(again.dir).toBe(u.dir);
    expect(fs.readFileSync(path.join(u.dir, 'source.md'), 'utf8')).toBe('# Ticket\n\nDo the thing.\n');
    expect(u.state.docs!['source.md']).toMatch(new RegExp(`^${ns}/units/SIT-42/docs/source\\.md/[^/]+\\.md$`));
    expect(commits(ctx.vault)).toBe(2); // init + create (unit.created and source.md together)
    expect(listUnitIds(ctx.vault, ns)).toEqual(['SIT-42']);
    expect(loadUnit(ctx, 'NOPE-1')).toBeNull();
    expect(() => createUnit(ctx, ns, 'SIT-42', created, null)).toThrow(/already exists/);
  });

  it('record appends one commit and returns replayed state', () => {
    const { ctx, u } = setup();
    const before = commits(ctx.vault);
    const next = record(ctx, u, [
      { type: 'stage.advanced', data: { to: 'build' } },
      { type: 'history.note', data: { text: 'first' } },
      { type: 'history.note', data: { text: 'second' } },
    ]);
    expect(commits(ctx.vault)).toBe(before + 1);
    expect(next.state.stage).toBe('build');
    expect(next.state.history!.map((h) => h.split(' ').slice(1).join(' '))).toEqual(['first', 'second']);
    const { events } = readEvents(ctx.vault, eventsDir(ctx.vault, u.ns, u.id));
    expect(events.map((e) => e.type)).toEqual(['unit.created', 'doc.written', 'stage.advanced', 'history.note', 'history.note']);
    expect(events.every((e) => e.actor.email === 'harness@example.test')).toBe(true);
  });

  it('record captures an agent-written plan.md as doc.written', () => {
    const { ctx, u } = setup();
    fs.writeFileSync(path.join(u.dir, 'plan.md'), '# Plan\n');
    const next = record(ctx, u, []);
    const rel = next.state.docs!['plan.md']!;
    expect(rel).toMatch(new RegExp(`^${u.ns}/units/SIT-42/docs/plan\\.md/[^/]+\\.md$`));
    expect(fs.readFileSync(path.join(ctx.vault, rel), 'utf8')).toBe('# Plan\n');
    const after = commits(ctx.vault);
    record(ctx, u, []);
    expect(commits(ctx.vault)).toBe(after); // nothing changed, nothing committed
  });

  it('record stores a review json under its own extension', () => {
    const { ctx, u } = setup();
    fs.writeFileSync(path.join(u.dir, 'reviews', 'cycle-1.json'), '{"ok":true}');
    const next = record(ctx, u, []);
    expect(next.state.docs!['reviews/cycle-1.json']).toMatch(/\/docs\/reviews\/cycle-1\.json\/[^/]+\.json$/);
  });

  it('record refuses a payload with a private key', () => {
    const { ctx, u } = setup();
    const before = commits(ctx.vault);
    expect(() => record(ctx, u, [{ type: 'history.note', data: { text: `oops ${PEM_LINE}` } }])).toThrow(ScreenError);
    fs.writeFileSync(path.join(u.dir, 'plan.md'), `${PEM_LINE}\n`);
    try {
      record(ctx, u, [{ type: 'history.note', data: { text: 'fine' } }]);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ScreenError);
      expect((e as ScreenError).findings.join(' ')).toContain('plan.md');
    }
    expect(commits(ctx.vault)).toBe(before);
    expect(captureDocs(ctx.vault, u.dir, u.state).map((d) => d.name)).toEqual(['plan.md']);
  });

  it('record redacts an email in event data instead of refusing it', () => {
    const { ctx, u } = setup();
    const after = record(ctx, u, [{ type: 'answers.recorded', data: { answers: { 'Ask bob@acme.io?': 'mail jane.doe@acme.io' } } }, { type: 'history.note', data: { text: 'asked bob@acme.io' } }]);
    expect(after.state.history!.at(-1)).toMatch(/asked <email>$/);
    expect(after.state.answers).toEqual({ 'Ask <email>?': 'mail <email>' });
  });

  it('a credential embedded in a URL before an @host is refused, not redacted', () => {
    const { ctx, u } = setup();
    const before = commits(ctx.vault);
    const url = `https://x-access-token:ghp_${'a1B2c3D4e5'.repeat(3)}abcdef@github.com/acme/repo.git`;
    expect(() => record(ctx, u, [{ type: 'history.note', data: { text: `cloned ${url}` } }])).toThrow(ScreenError);
    expect(commits(ctx.vault)).toBe(before);
  });

  it('a token immediately followed by @domain is refused', () => {
    const { ctx, u } = setup();
    const before = commits(ctx.vault);
    expect(() => record(ctx, u, [{ type: 'history.note', data: { text: `token=${'AbC123xYz9'.repeat(2)}abcd@example.com` } }])).toThrow(ScreenError);
    expect(commits(ctx.vault)).toBe(before);
  });

  it('a plain email in run output is still redacted to <email>', () => {
    const { ctx, u } = setup();
    const after = record(ctx, u, [{ type: 'history.note', data: { text: 'ran as jane.doe@acme.io ok' } }]);
    expect(after.state.history!.at(-1)).toMatch(/ran as <email> ok$/);
  });

  it('a ledger write with an embedded URL credential is refused', () => {
    const { ctx, ns } = setup();
    const before = commits(ctx.vault);
    const url = `https://x-access-token:ghp_${'a1B2c3D4e5'.repeat(3)}abcdef@github.com/acme/repo.git`;
    const entry = { id: 'L-1', repo: ns, kind: 'ask' as const, text: `see ${url}`, origin_unit: null, created_at: '2026-12-14T00:00:00.000Z', status: 'open' as const };
    expect(() => recordLedger(ctx, ns, 'L-1', [{ type: 'ledger.added', data: { entry } }])).toThrow(ScreenError);
    expect(commits(ctx.vault)).toBe(before);
  });

  it('record still refuses a credential in event data', () => {
    const { ctx, u } = setup();
    expect(() => record(ctx, u, [{ type: 'history.note', data: { text: '-----BEGIN RSA PRIVATE KEY-----' } }])).toThrow(ScreenError);
  });

  it('record leaves docs uncaptured when the commit fails', () => {
    const { ctx, u } = setup();
    fs.writeFileSync(path.join(u.dir, 'plan.md'), '# Plan\n');
    const lock = path.join(ctx.vault, '.git', 'index.lock');
    fs.writeFileSync(lock, '');
    try {
      expect(() => record(ctx, u, [])).toThrow();
    } finally {
      fs.rmSync(lock);
    }
    expect(captureDocs(ctx.vault, u.dir, u.state).map((d) => d.name)).toEqual(['plan.md']);
  });

  it('loadUnit overlays the local worktree', () => {
    const { ctx, u } = setup();
    fs.writeFileSync(path.join(u.dir, 'local.json'), JSON.stringify({ worktree: '~/wt/sit-42' }));
    expect(loadUnit(ctx, 'SIT-42')!.state.worktree).toBe(path.join(ctx.env.HARNESS_HOME!, 'wt/sit-42'));
  });

  it('loadUnit with materialize:false writes nothing', () => {
    const { ctx, u } = setup();
    fs.rmSync(u.dir, { recursive: true, force: true });
    const head = runGit(['rev-parse', 'HEAD'], ctx.vault);
    const ro = loadUnit(ctx, 'SIT-42', { materialize: false })!;
    expect(ro.state.id).toBe('SIT-42');
    expect(ro.dir).toBe(u.dir);
    expect(fs.existsSync(u.dir)).toBe(false);
    expect(runGit(['rev-parse', 'HEAD'], ctx.vault)).toBe(head);
    expect(runGit(['status', '--porcelain'], ctx.vault)).toBe('');
  });

  it('actorOf prefers ctx.actor', () => {
    expect(actorOf(makeCtx()).agent).toBe('test-agent');
  });

  it('team mode namespaces remoteless repos per person', () => {
    const repo = makeRepo({});
    const dir = localDirSegment(path.basename(repo));
    const hash = createHash('sha256').update('dev@acme.io').digest('hex').slice(0, 8);
    expect(namespaceFor(repo)).toBe(`local/${dir}`);
    expect(namespaceFor(repo, { personalEmail: 'dev@acme.io' })).toBe(`local/${hash}/${dir}`);
    const remote = makeRepo({}, { remote: 'git@github.com:acme/web.git' });
    expect(namespaceFor(remote, { personalEmail: 'dev@acme.io' })).toBe('github.com/acme/web');
  });
});

describe('namespaceFor in a linked worktree', () => {
  it('matches the main checkout when there is no remote (solo and team mode)', () => {
    const main = makeRepo({ 'a.txt': 'a\n' });
    const linked = path.join(makeTmpDir('linked-wt'), 'some-other-folder');
    runGit(['worktree', 'add', '-q', '-b', 'feature-x', linked], main);
    expect(namespaceFor(linked)).toBe(namespaceFor(main));
    expect(namespaceFor(linked, { personalEmail: 'ada@example.com' })).toBe(namespaceFor(main, { personalEmail: 'ada@example.com' }));
    expect(namespaceFor(linked)).toBe(`local/${localDirSegment(path.basename(main))}`);
  });

  it('is unchanged for a plain checkout in a subfolder', () => {
    const main = makeRepo({ 'a.txt': 'a\n' });
    fs.mkdirSync(path.join(main, 'sub'));
    expect(namespaceFor(path.join(main, 'sub'))).toBe(namespaceFor(main));
  });
});
