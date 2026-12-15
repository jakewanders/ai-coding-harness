import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildSnapshot, type Card, type Snapshot } from '../../src/board/snapshot.js';
import { newEventId, type EventType, type HarnessEvent } from '../../src/store/events.js';
import { ensureStore } from '../../src/store/log.js';
import { STATUS_ORDER, claimActivityAt, isStale } from '../../src/team/claims.js';
import { replayUnit } from '../../src/store/replay.js';
import { fetchThrottled, pendingCount, pushWithRetry } from '../../src/team/sync.js';
import type { Actor } from '../../src/team/identity.js';
import { appendEvents } from '../helpers/store.js';
import { makeTeam, teamGit } from '../helpers/team.js';
import { makeTmpDir } from '../helpers/tmp.js';

const NOW = new Date('2026-09-04T12:00:00.000Z');
const OPTS = { now: NOW, staleMinutes: 120 };
const NS = 'example.test/acme/web';
const jake: Actor = { email: 'jake@example.test', name: 'Jake Nelson', agent: 's-jake', machine: 'm1' };
const maria: Actor = { email: 'maria@example.test', name: 'Maria Lopez', agent: 's-maria', machine: 'm2' };

let seq = 0;
const minsAgo = (m: number): string => new Date(NOW.getTime() - m * 60_000).toISOString();
const daysAgo = (d: number): string => minsAgo(d * 24 * 60);

function ev(ns: string, unit: string, type: EventType | string, data: unknown, at: string, actor: Actor = jake): HarnessEvent {
  const id = newEventId(new Date(at), actor, () => (seq++ % 0x10000).toString(16).padStart(4, '0'));
  return { schema: 1, id, repo: ns, unit, type: type as EventType, at, actor, data };
}

const created = (ref: string | null = null) => ({
  source: { kind: 'ticket', ref, pinned: false }, mode: 'standard', base_branch: 'main', tracked: true, kind: 'feature',
});
const report = (stage: string, outcome: 'done' | 'blocked' | 'failed', at: string, extra: Record<string, unknown> = {}) => ({
  report: { stage, cycle: 0, outcome, summary: 's', questions: [], artifacts: {}, at, ...extra },
});

/** A fresh solo store. */
function store(): string {
  const root = path.join(makeTmpDir('snap'), 'store');
  ensureStore(root);
  return root;
}

/** Create a unit (claimed by its creator at `at`), optionally releasing the claim at once. */
function unit(root: string, ns: string, id: string, opts: { at?: string; actor?: Actor; ref?: string | null; release?: boolean } = {}): void {
  const at = opts.at ?? minsAgo(5);
  const actor = opts.actor ?? jake;
  const events = [ev(ns, id, 'unit.created', created(opts.ref ?? null), at, actor)];
  if (opts.release) events.push(ev(ns, id, 'claim.released', { reason: 'manual' }, at, actor));
  appendEvents(root, events);
}

function add(root: string, ns: string, id: string, type: EventType | string, data: unknown, at: string, actor: Actor = jake): void {
  appendEvents(root, [ev(ns, id, type, data, at, actor)]);
}

/** Write a shared doc of a unit, the way the store does: a doc.written event and its file in one commit. */
function doc(root: string, ns: string, id: string, name: string, content: string, at = minsAgo(4)): void {
  const e = ev(ns, id, 'doc.written', {}, at);
  const rel = `${ns}/units/${id}/docs/${name}/${e.id}.md`;
  e.data = { name, file: rel };
  appendEvents(root, [e], [{ rel, content }]);
}

/** Finish a unit: advance to wrap_up, report done there, release the claim. */
function finish(root: string, ns: string, id: string, at: string, actor: Actor = jake): void {
  appendEvents(root, [
    ev(ns, id, 'stage.advanced', { to: 'wrap_up' }, at, actor),
    ev(ns, id, 'report.recorded', report('wrap_up', 'done', at), at, actor),
    ev(ns, id, 'claim.released', { reason: 'done' }, at, actor),
  ]);
}

const card = (s: Snapshot, id: string): Card => {
  const c = s.cards.find((x) => x.id === id);
  if (!c) throw new Error(`no card ${id}: ${s.cards.map((x) => x.id).join(', ')}`);
  return c;
};

describe('buildSnapshot', () => {
  it('cards carry derived status and owner name', () => {
    const root = store();
    unit(root, NS, 'SIT-1', { release: true }); // ready
    unit(root, NS, 'SIT-2', { actor: maria, at: minsAgo(10) }); // in progress
    unit(root, NS, 'SIT-3', { at: minsAgo(300) }); // stale
    unit(root, NS, 'SIT-4', { at: minsAgo(20) });
    add(root, NS, 'SIT-4', 'report.recorded', report('define', 'blocked', minsAgo(19), { questions: ['Which API?', 'Which auth?'] }), minsAgo(19));
    unit(root, NS, 'SIT-5', { actor: maria, at: minsAgo(8) });
    add(root, NS, 'SIT-5', 'depends.set', { on: ['SIT-2'] }, minsAgo(7), maria);
    // Maria later goes by another name: the board uses the latest one seen for her email.
    add(root, NS, 'SIT-2', 'activity', {}, minsAgo(2), { ...maria, name: 'Maria L.' });

    const s = buildSnapshot(root, OPTS);
    expect(s.cards.map((c) => [c.id, c.status])).toEqual([
      ['SIT-1', 'ready'], ['SIT-2', 'in_progress'], ['SIT-5', 'blocked'], ['SIT-4', 'waiting_on_human'], ['SIT-3', 'stale'],
    ].sort((a, b) => STATUS_ORDER.indexOf(a[1] as never) - STATUS_ORDER.indexOf(b[1] as never) || a[0]!.localeCompare(b[0]!)));
    expect(card(s, 'SIT-1').owner).toBeNull();
    expect(card(s, 'SIT-2').owner).toEqual({ email: maria.email, name: 'Maria L.' });
    expect(card(s, 'SIT-2').lastActivityAt).toBe(minsAgo(2));
    expect(card(s, 'SIT-3').owner).toEqual({ email: jake.email, name: 'Jake Nelson' });
    expect(card(s, 'SIT-4').signal).toBe('2 questions');
    expect(card(s, 'SIT-5').signal).toBe('Waits on SIT-2');
    expect(card(s, 'SIT-1')).toMatchObject({ project: NS, stage: 'define', stageIndex: 0, cycle: 0, unsynced: false, acknowledged: [] });
    expect(s.people).toEqual([{ email: jake.email, name: 'Jake Nelson' }, { email: maria.email, name: 'Maria L.' }]);
    expect(s).toMatchObject({ team: null, syncedAt: null, syncError: null, intervalSeconds: 30, skipped: 0 });
  });

  it('done older than 14 days is left out', () => {
    const root = store();
    for (const id of ['OLD', 'RECENT', 'FUTURE', 'EDGE']) unit(root, NS, id, { at: daysAgo(30) });
    finish(root, NS, 'OLD', daysAgo(20));
    finish(root, NS, 'RECENT', daysAgo(3));
    finish(root, NS, 'EDGE', daysAgo(13.9));
    // A skewed clock dates this one in the future: clamped to now, so it shows.
    finish(root, NS, 'FUTURE', new Date(NOW.getTime() + 3 * 86_400_000).toISOString());
    // A released inspect-only unit is done too (R64), dated by its flow report.
    unit(root, NS, 'FLOW', { at: daysAgo(40) });
    appendEvents(root, [
      ev(NS, 'FLOW', 'report.recorded', report('inspect', 'done', daysAgo(30)), daysAgo(30)),
      ev(NS, 'FLOW', 'claim.released', { reason: 'manual' }, daysAgo(30)),
    ]);

    const s = buildSnapshot(root, OPTS);
    expect(s.cards.map((c) => c.id).sort()).toEqual(['EDGE', 'FUTURE', 'RECENT']);
    expect(s.cards.every((c) => c.status === 'done' && c.owner === null && c.stageIndex === 5)).toBe(true);
    // The counts still cover every unit, so the page can link to the older ones.
    expect(s.projects).toEqual([{ ns: NS, counts: { ready: 0, in_progress: 0, waiting_on_human: 0, blocked: 0, stale: 0, done: 5 } }]);
    expect(buildSnapshot(root, { ...OPTS, doneDays: 25 }).cards.map((c) => c.id).sort()).toEqual(['EDGE', 'FUTURE', 'OLD', 'RECENT']);
  });

  it('carries doneDays, and who finished each done unit (R87)', () => {
    const root = store();
    unit(root, NS, 'D-1', { actor: maria, at: daysAgo(5) });
    finish(root, NS, 'D-1', daysAgo(4), maria);
    // Maria later goes by another name: the latest one is shown.
    add(root, NS, 'D-1', 'activity', {}, daysAgo(1), { ...maria, name: 'Maria L.' });
    // Jake starts it and lets go, Maria claims and finishes it: she ended the claim. A later stray release from
    // Jake ends nothing (replay ignores it), so it does not make him the finisher.
    unit(root, NS, 'D-2', { at: daysAgo(6), release: true });
    add(root, NS, 'D-2', 'claim.taken', { acknowledged: [], takeover_of: null }, daysAgo(3), maria);
    finish(root, NS, 'D-2', daysAgo(2), maria);
    add(root, NS, 'D-2', 'claim.released', { reason: 'manual' }, daysAgo(1.5), jake);
    // Reported done at wrap_up, not released yet: the holder still has the claim and counts as the finisher.
    unit(root, NS, 'D-3', { at: daysAgo(2) });
    add(root, NS, 'D-3', 'stage.advanced', { to: 'wrap_up' }, daysAgo(1));
    add(root, NS, 'D-3', 'report.recorded', report('wrap_up', 'done', daysAgo(1)), daysAgo(1));
    unit(root, NS, 'OPEN', { at: minsAgo(5) });
    unit(root, NS, 'OLD', { at: daysAgo(41), actor: maria });
    finish(root, NS, 'OLD', daysAgo(40), maria);

    const s = buildSnapshot(root, OPTS);
    expect(s.doneDays).toBe(14);
    expect(card(s, 'D-1')).toMatchObject({ status: 'done', owner: null, finishedBy: { email: maria.email, name: 'Maria L.' } });
    expect(card(s, 'D-2').finishedBy).toEqual({ email: maria.email, name: 'Maria L.' });
    expect(card(s, 'D-3')).toMatchObject({ status: 'done', finishedBy: { email: jake.email, name: 'Jake Nelson' } });
    expect(card(s, 'OPEN').finishedBy).toBeNull();
    // Whoever finished a card is listed with the people, so the people view can give them a row.
    expect(s.people.map((p) => p.email)).toEqual([jake.email, maria.email]);

    const all = buildSnapshot(root, { ...OPTS, doneDays: null });
    expect(all.doneDays).toBeNull();
    expect(all.cards.map((c) => c.id)).toContain('OLD');
    expect(buildSnapshot(root, { ...OPTS, doneDays: 25 }).doneDays).toBe(25);
  });

  it('counts per project per status', () => {
    const root = store();
    const other = 'example.test/acme/api';
    unit(root, NS, 'A-1', { release: true });
    unit(root, NS, 'A-2', { release: true });
    unit(root, NS, 'A-3');
    unit(root, other, 'B-1', { at: minsAgo(500) });
    unit(root, other, 'B-2');
    finish(root, other, 'B-2', minsAgo(1));

    const s = buildSnapshot(root, OPTS);
    const zero = Object.fromEntries(STATUS_ORDER.map((st) => [st, 0]));
    expect(s.projects).toEqual([
      { ns: other, counts: { ...zero, stale: 1, done: 1 } },
      { ns: NS, counts: { ...zero, ready: 2, in_progress: 1 } },
    ]);
    expect(s.cards.map((c) => c.project)).toEqual([other, other, NS, NS, NS]);
  });

  it('title comes from requirement heading', () => {
    const root = store();
    unit(root, NS, 'T-1', { ref: 'SIT-9' });
    doc(root, NS, 'T-1', 'requirement.md', 'Intro line\n\n# Greeting API\n\n# Second heading\n');
    unit(root, NS, 'T-2', { ref: 'SIT-10' });
    doc(root, NS, 'T-2', 'requirement.md', 'No heading at all\n');
    unit(root, NS, 'T-3');
    // A heading full of control characters and far too long is cleaned and capped.
    unit(root, NS, 'T-4');
    doc(root, NS, 'T-4', 'requirement.md', `#  Bad\u0007\u001b[31m title ${'x'.repeat(500)}\n`);
    // The latest version wins.
    unit(root, NS, 'T-5');
    doc(root, NS, 'T-5', 'requirement.md', '# First take\n', minsAgo(4));
    doc(root, NS, 'T-5', 'requirement.md', '# Second take\n', minsAgo(3));

    const s = buildSnapshot(root, OPTS);
    expect(card(s, 'T-1').title).toBe('Greeting API');
    expect(card(s, 'T-2').title).toBe('SIT-10');
    expect(card(s, 'T-3').title).toBe('T-3');
    const bad = card(s, 'T-4').title;
    expect(bad).toMatch(/^Bad \[31m title x+…$/);
    expect(bad.length).toBeLessThanOrEqual(120);
    expect(card(s, 'T-5').title).toBe('Second take');
  });

  it('reads titles only through the safe doc reader', () => {
    const root = store();
    unit(root, NS, 'L-1', { ref: 'SIT-11' });
    doc(root, NS, 'L-1', 'requirement.md', '# Real title\n');
    // Replace the committed doc on disk with a symlink to a file outside the store: refused, so the ref shows.
    const docs = path.join(root, NS, 'units', 'L-1', 'docs', 'requirement.md');
    const file = path.join(docs, fs.readdirSync(docs)[0]!);
    const outside = path.join(makeTmpDir('outside'), 'secret.md');
    fs.writeFileSync(outside, '# Secret from outside\n');
    fs.rmSync(file);
    fs.symlinkSync(outside, file);
    expect(card(buildSnapshot(root, OPTS), 'L-1').title).toBe('SIT-11');
  });

  it('unknown events are counted in skipped and the snapshot still builds', () => {
    const root = store();
    unit(root, NS, 'U-1');
    add(root, NS, 'U-1', 'mystery.event', { x: 1 }, minsAgo(3)); // unknown type: the reader skips it
    appendEvents(root, [{ ...ev(NS, 'U-1', 'activity', {}, minsAgo(2)), schema: 2 as never }]); // a newer schema
    add(root, NS, 'U-1', 'pr.threads', { threads: [] }, minsAgo(1)); // valid, but replay cannot apply it (no pr)
    const bad = `${NS}/units/U-1/events/20260904T115900000Z-abcdef-0001.json`;
    fs.writeFileSync(path.join(root, bad), '{ not json');
    teamGit(root, 'add', '-f', '--', bad);
    teamGit(root, '-c', 'user.name=x', '-c', 'user.email=x@example.test', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'hand edit');

    const s = buildSnapshot(root, OPTS);
    expect(s.skipped).toBe(4);
    expect(card(s, 'U-1').status).toBe('in_progress');
  });

  it('picks the signal by priority and words verdicts plainly', () => {
    const root = store();
    unit(root, NS, 'V-1');
    add(root, NS, 'V-1', 'review.verdict', { cycle: 0, verdict: 'ship' }, minsAgo(3));
    unit(root, NS, 'V-2');
    add(root, NS, 'V-2', 'review.verdict', { cycle: 0, verdict: 'needs_attention' }, minsAgo(3));
    // Questions beat dependencies, which beat verdicts.
    unit(root, NS, 'V-3');
    appendEvents(root, [
      ev(NS, 'V-3', 'review.verdict', { cycle: 0, verdict: 'ship' }, minsAgo(3)),
      ev(NS, 'V-3', 'depends.set', { on: ['V-1'] }, minsAgo(3)),
      ev(NS, 'V-3', 'report.recorded', report('define', 'blocked', minsAgo(3), { questions: ['Only one?'] }), minsAgo(3)),
    ]);
    unit(root, NS, 'V-4');
    appendEvents(root, [
      ev(NS, 'V-4', 'review.verdict', { cycle: 0, verdict: 'ship' }, minsAgo(3)),
      ev(NS, 'V-4', 'depends.set', { on: ['V-1', 'V-2', 'NOPE'] }, minsAgo(3)),
    ]);
    // Answered questions: the owner answered, work resumes (R24/R44), and no question signal is left.
    unit(root, NS, 'V-5');
    appendEvents(root, [
      ev(NS, 'V-5', 'report.recorded', report('define', 'blocked', minsAgo(3), { questions: ['Q?'] }), minsAgo(3)),
      ev(NS, 'V-5', 'answers.recorded', { answers: { 'Q?': 'yes' } }, minsAgo(2)),
    ]);

    const s = buildSnapshot(root, OPTS);
    expect(card(s, 'V-1').signal).toBe('Review says ship');
    expect(card(s, 'V-2').signal).toBe('Review wants changes');
    expect(card(s, 'V-3').signal).toBe('1 question');
    expect(card(s, 'V-4').signal).toBe('Waits on V-1, V-2 and NOPE');
    expect(card(s, 'V-5')).toMatchObject({ status: 'in_progress', signal: null });
  });

  it('marks units with commits the team remote does not have as unsynced', () => {
    const { machines } = makeTeam(1);
    const root = machines[0]!;
    unit(root, NS, 'P-1');
    teamGit(root, 'push', '-q', 'origin', 'main');
    teamGit(root, 'fetch', '-q', 'origin');
    unit(root, NS, 'P-2');
    add(root, NS, 'P-1', 'activity', {}, minsAgo(1)); // P-1 now has a local commit too
    unit(root, NS, 'P-3');
    teamGit(root, 'push', '-q', 'origin', 'main');
    teamGit(root, 'fetch', '-q', 'origin');
    unit(root, NS, 'P-4');
    appendEvents(root, [ev(NS, 'P-4', 'review.verdict', { cycle: 0, verdict: 'ship' }, minsAgo(1))]);

    const s = buildSnapshot(root, OPTS);
    expect(s.cards.map((c) => [c.id, c.unsynced])).toEqual([['P-1', false], ['P-2', false], ['P-3', false], ['P-4', true]]);
    expect(card(s, 'P-4').signal).toBe('Review says ship'); // a verdict outranks "Not synced yet"
    unit(root, NS, 'P-5');
    expect(card(buildSnapshot(root, OPTS), 'P-5')).toMatchObject({ unsynced: true, signal: 'Not synced yet' });
  });

  it('never marks a solo store unsynced', () => {
    const root = store();
    unit(root, NS, 'S-1');
    expect(card(buildSnapshot(root, OPTS), 'S-1')).toMatchObject({ unsynced: false, signal: null });
  });

  it('syncedAt is the last successful pull, not the last attempt, as the server reports it (final wave B10)', () => {
    const { machines } = makeTeam(1);
    const root = machines[0]!;
    expect(buildSnapshot(root, OPTS).syncedAt).toBeNull(); // cloned, never pulled
    const good = new Date('2026-12-15T09:00:00.000Z');
    expect(fetchThrottled(root, { force: true, now: () => good }).ok).toBe(true);
    expect(buildSnapshot(root, OPTS).syncedAt).toBe(good.toISOString());
    teamGit(root, 'remote', 'set-url', 'origin', path.join(makeTmpDir('gone'), 'missing.git'));
    expect(fetchThrottled(root, { force: true, now: () => new Date('2026-12-15T09:30:00.000Z') }).ok).toBe(false);
    expect(buildSnapshot(root, OPTS).syncedAt).toBe(good.toISOString());
  });

  it('reports a sync refusal as syncError', () => {
    const { machines } = makeTeam(1);
    const root = machines[0]!;
    unit(root, NS, 'R-1');
    expect(buildSnapshot(root, OPTS).syncError).toBeNull();
    // The upstream was rewritten: what was fetched no longer contains what this store last accepted (R75).
    const tree = teamGit(root, 'mktree');
    const orphan = teamGit(root, '-c', 'user.name=x', '-c', 'user.email=x@example.test', 'commit-tree', tree, '-m', 'rewritten');
    teamGit(root, 'update-ref', 'refs/harness/incoming/main', orphan);
    const s = buildSnapshot(root, OPTS);
    expect(s.syncError).toMatch(/^Sync stopped: refused: the team repo's history was rewritten upstream/);
    expect(s.syncError!.length).toBeLessThanOrEqual(500);
    expect(card(s, 'R-1').status).toBe('in_progress');
  });

  it('reads the team name, caps teammate names and exposes only owner emails', () => {
    const root = store();
    fs.writeFileSync(path.join(root, 'harness-team.yaml'), 'schema: 1\nname: Acme web team\n');
    teamGit(root, '-c', 'user.name=x', '-c', 'user.email=x@example.test', '-c', 'commit.gpgsign=false', 'commit', '-q', '-am', 'name');
    const loud: Actor = { ...maria, email: 'loud@example.test', name: `Lou\u0007d ${'n'.repeat(200)}` };
    unit(root, NS, 'N-1', { actor: loud });
    unit(root, NS, 'N-2', { actor: maria, release: true }); // Maria owns nothing: not listed
    const s = buildSnapshot(root, OPTS);
    expect(s.team).toBe('Acme web team');
    expect(s.people).toHaveLength(1);
    expect(s.people[0]!.email).toBe('loud@example.test');
    expect(s.people[0]!.name).toMatch(/^Lou d n+…$/);
    expect(s.people[0]!.name.length).toBeLessThanOrEqual(60);
    expect(card(s, 'N-1').owner!.name).toBe(s.people[0]!.name);
    expect(JSON.stringify(s)).not.toContain(maria.email);
  });

  it('shows the activity time the staleness rule trusts, never a skewed future one (R23)', () => {
    const root = store();
    const future = new Date(NOW.getTime() + 3_600_000).toISOString();
    appendEvents(root, [ev(NS, 'F-1', 'unit.created', created(), minsAgo(300)), ev(NS, 'F-1', 'activity', {}, future)]);
    const s = buildSnapshot(root, OPTS);
    // Stale, and last active when the claim was taken: not "active just now".
    expect(card(s, 'F-1')).toMatchObject({ status: 'stale', lastActivityAt: minsAgo(300) });
    // The same helper decides staleness, so the two cannot drift.
    appendEvents(root, [ev(NS, 'F-2', 'unit.created', created(), minsAgo(30))]);
    expect(card(buildSnapshot(root, OPTS), 'F-2')).toMatchObject({ status: 'in_progress', lastActivityAt: minsAgo(30) });
    const { state } = replayUnit([ev(NS, 'F-3', 'unit.created', created(), minsAgo(300)), ev(NS, 'F-3', 'activity', {}, future)]);
    expect(claimActivityAt(state!, NOW)).toBe(Date.parse(minsAgo(300)));
    expect(isStale(state!, NOW, 120)).toBe(true);
  });

  it('counts skipped ledger events too', () => {
    const root = store();
    unit(root, NS, 'L-1');
    const bad = `${NS}/ledger/L-ABCDEF/events/20260904T115900000Z-abcdef-0001.json`;
    fs.mkdirSync(path.dirname(path.join(root, bad)), { recursive: true });
    fs.writeFileSync(path.join(root, bad), '{ nope');
    // And a namespace with only a ledger.
    const lone = 'example.test/acme/ledger-only/ledger/L-XYZ/events/20260904T115900000Z-abcdef-0002.json';
    fs.mkdirSync(path.dirname(path.join(root, lone)), { recursive: true });
    fs.writeFileSync(path.join(root, lone), '{ nope');
    teamGit(root, 'add', '-f', '--', bad, lone);
    teamGit(root, '-c', 'user.name=x', '-c', 'user.email=x@example.test', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'hand edit');
    const s = buildSnapshot(root, OPTS);
    expect(s.skipped).toBe(2);
    expect(s.projects.map((p) => p.ns)).toEqual([NS]);
  });

  it('a done card shows no question or dependency signal', () => {
    const root = store();
    unit(root, NS, 'D-1', { at: minsAgo(30) });
    unit(root, NS, 'D-2', { at: minsAgo(30) });
    appendEvents(root, [
      ev(NS, 'D-2', 'depends.set', { on: ['D-1'] }, minsAgo(29)),
      ev(NS, 'D-2', 'report.recorded', report('inspect', 'blocked', minsAgo(28), { questions: ['Still open?'] }), minsAgo(28)),
    ]);
    finish(root, NS, 'D-2', minsAgo(10));
    add(root, NS, 'D-2', 'review.verdict', { cycle: 0, verdict: 'ship' }, minsAgo(9));
    unit(root, NS, 'D-3', { at: minsAgo(30) });
    appendEvents(root, [ev(NS, 'D-3', 'depends.set', { on: ['D-1'] }, minsAgo(29))]);
    finish(root, NS, 'D-3', minsAgo(10));
    const s = buildSnapshot(root, OPTS);
    expect(card(s, 'D-2')).toMatchObject({ status: 'done', signal: 'Review says ship' });
    expect(card(s, 'D-3')).toMatchObject({ status: 'done', signal: null });
  });

  it('takes the title from the first heading outside code blocks, reading only the start of the doc', () => {
    const root = store();
    unit(root, NS, 'C-1', { ref: 'SIT-12' });
    doc(root, NS, 'C-1', 'requirement.md', '```\n# not a heading\n```\n~~~sh\n# nor this\n~~~\n# Real title\n');
    unit(root, NS, 'C-2', { ref: 'SIT-13' });
    // The heading sits past the prefix the reader looks at: the ref shows, and the big doc is never read whole.
    doc(root, NS, 'C-2', 'requirement.md', `${'filler line\n'.repeat(20_000)}# Too far down\n`);
    const s = buildSnapshot(root, OPTS);
    expect(card(s, 'C-1').title).toBe('Real title');
    expect(card(s, 'C-2').title).toBe('SIT-13');
  });

  it('maps unsynced units across two clones through sync', () => {
    const { machines } = makeTeam(2);
    const [a, b] = machines as [string, string];
    unit(a, NS, 'X');
    expect(card(buildSnapshot(a, OPTS), 'X').unsynced).toBe(true);
    expect(pushWithRetry(a).ok).toBe(true);
    expect(card(buildSnapshot(a, OPTS), 'X').unsynced).toBe(false);
    unit(b, NS, 'Y', { actor: maria });
    expect(fetchThrottled(b, { force: true }).ok).toBe(true); // rebases Y onto X
    expect(buildSnapshot(b, OPTS).cards.map((c) => [c.id, c.unsynced])).toEqual([['X', false], ['Y', true]]);
    expect(pendingCount(b)).toBe(1);
    add(b, NS, 'X', 'activity', {}, minsAgo(1), maria);
    expect(buildSnapshot(b, OPTS).cards.map((c) => [c.id, c.unsynced])).toEqual([['X', true], ['Y', true]]);
    expect(pushWithRetry(b).ok).toBe(true);
    expect(buildSnapshot(b, OPTS).cards.every((c) => !c.unsynced)).toBe(true);
  });

  it('is empty for a folder with no store', () => {
    const s = buildSnapshot(makeTmpDir('nostore'), OPTS);
    expect(s).toMatchObject({ team: null, cards: [], projects: [], people: [], skipped: 0, syncError: null });
  });
});
