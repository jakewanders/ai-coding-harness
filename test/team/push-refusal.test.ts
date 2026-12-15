import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildSnapshot } from '../../src/board/snapshot.js';
import { runSessionStart } from '../../src/hooks/session-start.js';
import { EVENT_SCHEMA, newEventId, type HarnessEvent } from '../../src/store/events.js';
import { runDoctor } from '../../src/system/doctor.js';
import type { Actor } from '../../src/team/identity.js';
import { teamStatus } from '../../src/team/setup.js';
import { fetchStampFile, fetchThrottled, pendingCount, pushWithRetry, syncRefusal } from '../../src/team/sync.js';
import { makeCtx, repoRoot } from '../helpers/ctx.js';
import { makeRepo } from '../helpers/git.js';
import { appendEvents } from '../helpers/store.js';
import { makeTeam, teamGit } from '../helpers/team.js';
import { makeTmpDir } from '../helpers/tmp.js';

// Final wave A1 (final review I1): a push moves the accepted upstream; nothing that reads refs at rest may read that
// as "the team repo's history was rewritten upstream" before the next fetch lands.

const NS = 'github.com/acme/app';
const NOW = new Date();
const ada: Actor = { email: 'ada@example.test', name: 'Ada Byron', agent: 'sess-ada', machine: 'm1' };

function note(at: Date): HarnessEvent {
  return { schema: EVENT_SCHEMA, id: newEventId(at, ada), repo: NS, unit: 'U-1', type: 'history.note', at: at.toISOString(), actor: ada, data: { text: 'hi' } };
}

/** A joined machine that fetched (so its incoming ref exists), then wrote and pushed with no fetch since. */
function pushedWithNoFetchSince() {
  const { remote, machines } = makeTeam(1);
  const root = machines[0]!;
  expect(fetchThrottled(root, { force: true }).ok).toBe(true);
  appendEvents(root, [note(new Date(Date.now() - 1000))]);
  expect(pushWithRetry(root)).toMatchObject({ ok: true, pushed: true });
  // Keep the surfaces inside the fetch throttle, so none of them fetches the false alarm away.
  fs.writeFileSync(fetchStampFile(root), String(Date.now()));
  return { remote, root };
}

/** Replace the remote's history with an unrelated one: a real rewrite (R75). */
function rewriteRemote(remote: string): void {
  const other = makeTmpDir('rewrite');
  teamGit(other, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(other, 'harness-team.yaml'), 'schema: 1\n');
  teamGit(other, 'add', '.');
  teamGit(other, '-c', 'user.name=X', '-c', 'user.email=x@example.test', 'commit', '-q', '-m', 'new');
  teamGit(other, 'push', '-q', '--force', remote, 'main:main');
}

function machineEnv(root: string): NodeJS.ProcessEnv {
  const config = path.join(makeTmpDir('pr-config'), 'config.yaml');
  fs.writeFileSync(config, 'schema: 1\n');
  return { ...process.env, HARNESS_VAULT: root, HARNESS_CONFIG: config, HARNESS_IDENTITY: ada.email, HARNESS_SESSION_ID: ada.agent };
}

describe('no false rewrite after a push (final wave A1)', () => {
  it('syncRefusal reports nothing after a successful push with no fetch since, and the incoming ref moved with it', () => {
    const { remote, root } = pushedWithNoFetchSince();
    expect(pendingCount(root)).toBe(0);
    expect(syncRefusal(root)).toBeNull();
    expect(teamGit(root, 'rev-parse', 'refs/harness/incoming/main')).toBe(teamGit(remote, 'rev-parse', 'refs/heads/main'));
  });

  it('an incoming ref behind what this store accepted is nothing to report (a fetch that landed after a push)', () => {
    const { root } = pushedWithNoFetchSince();
    teamGit(root, 'update-ref', 'refs/harness/incoming/main', 'refs/remotes/origin/main~1');
    expect(syncRefusal(root)).toBeNull();
  });

  it('team status, SessionStart, doctor and the board snapshot show no refusal after a push', async () => {
    const { root } = pushedWithNoFetchSince();
    const env = machineEnv(root);
    const cwd = makeRepo({ 'README.md': 'x\n' });

    const status = teamStatus({ env, cwd, pluginRoot: repoRoot, now: NOW });
    expect(status.code, status.err.join('\n')).toBe(0);
    expect(status.out.join('\n')).not.toMatch(/stuck|rewritten/);

    const start = await runSessionStart({ event: 'session-start', cwd }, { env, now: () => NOW });
    expect(start.summary).not.toMatch(/stuck|rewritten/);

    expect(runDoctor(makeCtx({ cwd, env, vault: root })).team.syncRefusal).toBeNull();
    expect(buildSnapshot(root, { now: NOW, staleMinutes: 120 }).syncError).toBeNull();
  });

  it('a real rewrite after a push still reports, on every surface', async () => {
    const { remote, root } = pushedWithNoFetchSince();
    rewriteRemote(remote);
    expect(fetchThrottled(root, { force: true }).detail).toMatch(/history was rewritten upstream/);
    expect(syncRefusal(root)).toMatch(/history was rewritten upstream/);
    const env = machineEnv(root);
    const cwd = makeRepo({ 'README.md': 'x\n' });
    expect(teamStatus({ env, cwd, pluginRoot: repoRoot, now: NOW }).out.join('\n')).toMatch(/sync is stuck: refused: the team repo's history was rewritten upstream/);
    expect((await runSessionStart({ event: 'session-start', cwd }, { env, now: () => NOW })).summary).toMatch(/history was rewritten upstream/);
    expect(runDoctor(makeCtx({ cwd, env, vault: root })).team.syncRefusal).toMatch(/history was rewritten upstream/);
    expect(buildSnapshot(root, { now: NOW, staleMinutes: 120 }).syncError).toMatch(/history was rewritten upstream/);
  });
});
