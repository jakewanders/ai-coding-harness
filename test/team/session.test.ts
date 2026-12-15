import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { localRoot } from '../../src/store/paths.js';
import { agentId, resolveActor } from '../../src/team/identity.js';
import { hookParentPid, isSessionId, readSessionId, sessionsDir, writeSessionId } from '../../src/team/session.js';
import { makeRepo } from '../helpers/git.js';
import { makeTmpDir } from '../helpers/tmp.js';

const UUID = '5f0c2a4e-1b7d-4e8a-9c3f-0d2b6a7e8f91';

function env(over: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env, HARNESS_HOME: makeTmpDir('session-home'), ...over };
  delete e.HARNESS_SESSION_ID;
  delete e.HARNESS_LOCAL;
  delete e.CLAUDE_PID;
  return { ...e, ...over };
}

describe('session id handoff', () => {
  it('session id written by hook is read by server for the same ppid', () => {
    const e = env();
    writeSessionId(e, 4242, UUID);
    expect(readSessionId(e, 4242)).toBe(UUID);
    expect(readSessionId(e, 4243)).toBeNull();
    expect(fs.existsSync(path.join(localRoot(e), 'sessions', '4242.json'))).toBe(true);
    expect(sessionsDir(e)).toBe(path.join(localRoot(e), 'sessions'));
    // Written atomically: no temp file is left beside it.
    expect(fs.readdirSync(sessionsDir(e))).toEqual(['4242.json']);
  });

  it('the server re-reads the id on every call, so a new id after /clear takes effect', () => {
    const e = env();
    expect(agentId(e)).toBe(`pid-${process.ppid}`);
    writeSessionId(e, process.ppid, 'session-one');
    expect(agentId(e)).toBe('session-one');
    writeSessionId(e, process.ppid, 'session-two');
    expect(agentId(e)).toBe('session-two');
    const repo = makeRepo({ 'README.md': 'x\n' });
    expect(resolveActor(repo, { ...e, HARNESS_IDENTITY: 'ada@example.com' }).agent).toBe('session-two');
  });

  it('HARNESS_SESSION_ID wins over the file, and an empty one is ignored', () => {
    const e = env();
    writeSessionId(e, process.ppid, 'from-file');
    expect(agentId({ ...e, HARNESS_SESSION_ID: 'from-env' })).toBe('from-env');
    expect(agentId({ ...e, HARNESS_SESSION_ID: '' })).toBe('from-file');
    expect(agentId({ ...e, HARNESS_SESSION_ID: '   ' })).toBe('from-file');
    // A hook passes the payload's session id; the env still wins.
    expect(agentId(e, { sessionId: 'from-payload' })).toBe('from-payload');
    expect(agentId({ ...e, HARNESS_SESSION_ID: 'from-env' }, { sessionId: 'from-payload' })).toBe('from-env');
    expect(agentId(e, { sessionId: '../../etc' })).toBe('from-file');
  });

  it('refuses a bad pid or session id before touching the filesystem', () => {
    const e = env();
    for (const pid of [0, -1, 1.5, Number.NaN, 2 ** 40]) expect(() => writeSessionId(e, pid, UUID), String(pid)).toThrow(/pid/);
    for (const id of ['', '../x', 'a/b', 'x'.repeat(200), 'ok\nno', '.hidden']) expect(() => writeSessionId(e, 4242, id), JSON.stringify(id)).toThrow(/session id/);
    expect(fs.existsSync(sessionsDir(e))).toBe(false);
    expect(isSessionId(UUID)).toBe(true);
    expect(readSessionId(e, -3)).toBeNull();
  });

  it('reads a damaged or hand-edited file as no session id', () => {
    const e = env();
    fs.mkdirSync(sessionsDir(e), { recursive: true });
    fs.writeFileSync(path.join(sessionsDir(e), '4242.json'), '{not json');
    expect(readSessionId(e, 4242)).toBeNull();
    fs.writeFileSync(path.join(sessionsDir(e), '4242.json'), JSON.stringify({ session_id: '../../evil' }));
    expect(readSessionId(e, 4242)).toBeNull();
    expect(agentId(e)).toBe(`pid-${process.ppid}`);
  });

  it('prunes files left by processes that have exited', () => {
    const e = env();
    const gone = spawnSync(process.execPath, ['-e', '0']).pid!;
    fs.mkdirSync(sessionsDir(e), { recursive: true });
    fs.writeFileSync(path.join(sessionsDir(e), `${gone}.json`), JSON.stringify({ session_id: 'old' }));
    writeSessionId(e, process.pid, UUID);
    expect(fs.existsSync(path.join(sessionsDir(e), `${gone}.json`))).toBe(false);
    expect(readSessionId(e, process.pid)).toBe(UUID);
  });

  it('keys the hook by CLAUDE_PID when it is a valid pid, else by the parent pid', () => {
    expect(hookParentPid({ CLAUDE_PID: '31337' })).toBe(31337);
    expect(hookParentPid({ CLAUDE_PID: 'abc' })).toBe(process.ppid);
    expect(hookParentPid({ CLAUDE_PID: '0' })).toBe(process.ppid);
    expect(hookParentPid({})).toBe(process.ppid);
  });
});
