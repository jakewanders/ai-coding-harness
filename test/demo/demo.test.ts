import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildSnapshot } from '../../src/board/snapshot.js';
import { main } from '../../src/cli.js';
import { userConfigPath } from '../../src/config/load.js';
import { dotenvPath } from '../../src/config/dotenv.js';
import { runDemo } from '../../src/demo/run.js';
import { cacheRoot, defaultHome, localRoot, vaultRoot } from '../../src/store/paths.js';
import { teamGit } from '../helpers/team.js';
import { REAL_HOME } from '../helpers/tmp.js';

const noStack = (text: string) => expect(text).not.toMatch(/\n\s+at /);

/** What the demo prints, line by line, and what each HARNESS_* path resolved to while it printed. */
function recorder() {
  const lines: string[] = [];
  const resolved: string[][] = [];
  const io = {
    out: (s: string) => {
      lines.push(s);
      const env = process.env;
      resolved.push([
        vaultRoot(env), localRoot(env), cacheRoot(env), userConfigPath(env), defaultHome(env), dotenvPath(env),
        env.HOME ?? '', env.GIT_CONFIG_GLOBAL ?? '',
      ]);
    },
    err: (s: string) => lines.push(s),
  };
  return { io, lines, resolved };
}

/** The bits of the real home a run could change: the .harness folder and the user's git config files. */
function realHomeMarks() {
  const mtime = (p: string) => (fs.existsSync(p) ? fs.statSync(p).mtimeMs : null);
  return {
    harness: fs.existsSync(path.join(REAL_HOME, '.harness')),
    gitconfig: mtime(path.join(REAL_HOME, '.gitconfig')),
    xdgGitconfig: mtime(path.join(REAL_HOME, '.config', 'git', 'config')),
  };
}

const baseOf = (): string | null => (process.env.HARNESS_HOME ? path.dirname(path.dirname(process.env.HARNESS_HOME)) : null);

/** Words, not stage ids: no snake_case word in anything the demo prints itself. */
const SNAKE = /\b[a-z]+_[a-z_]+\b/;

// Each run drives two machines through about forty git commands and pushes: give it room under a loaded full run.
describe('harness demo', { timeout: 120_000 }, () => {
  it('demo ends with DEMO-1 done and DEMO-2 ready', async () => {
    const { io, lines } = recorder();
    const r = await runDemo({ keep: true, serve: false, open: false, io });
    const base = path.dirname(r.remote);
    try {
      expect(r.url).toBeNull();
      expect(r.machines).toHaveLength(2);
      for (const m of r.machines) expect(m.startsWith(base + path.sep)).toBe(true);
      const snap = buildSnapshot(r.machines[0]!, { now: new Date(), staleMinutes: 120 });
      const card = (id: string) => snap.cards.find((c) => c.id === id);
      expect(card('DEMO-1')?.status).toBe('done');
      expect(card('DEMO-1')?.finishedBy?.email).toBe('ada@example.test');
      expect(card('DEMO-2')?.status).toBe('ready');
      expect(card('DEMO-2')?.owner).toBeNull();
      expect(snap.people.map((p) => p.email)).toContain('ada@example.test');

      const text = lines.join('\n');
      noStack(text);
      expect(text).toMatch(/Ada started DEMO-1/);
      expect(text).toMatch(/Ben tried to claim DEMO-1/);
      expect(text).toMatch(/already claimed|Ada Example/);
      expect(text).toMatch(/says yes/);
      expect(text).toMatch(/DEMO-1 is done/);
      expect(text).toContain(base);
      // The gates-off mode is said once, before the first unit starts in it (m1).
      const gatesOff = lines.findIndex((l) => /demo run mode that turns every stage gate off/.test(l));
      expect(gatesOff).toBeGreaterThanOrEqual(0);
      expect(gatesOff).toBeLessThan(lines.findIndex((l) => /Ada started DEMO-1/.test(l)));
      expect(lines.filter((l) => /stage gate off/.test(l))).toHaveLength(1);
      for (const line of lines) {
        // Sentence case, words not ids, and whole sentences (m2). Warning bullets come from the engine.
        expect(line).not.toMatch(/^[A-Z ]{6,}$/);
        if (line.startsWith('  - ')) continue;
        expect(line, line).not.toMatch(SNAKE);
        expect(line, line).toMatch(/^[A-Z].*[.:?]$/);
      }
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it('demo leaves the real home untouched', async () => {
    const before = realHomeMarks();
    const envBefore = { ...process.env };
    const { io, lines, resolved } = recorder();
    const r = await runDemo({ keep: false, serve: false, open: false, io });
    const base = path.dirname(r.remote);
    expect(lines.length).toBeGreaterThan(5);
    for (const paths of resolved) {
      for (const p of paths) expect(p.startsWith(base + path.sep), `${p} is outside ${base}`).toBe(true);
    }
    expect(fs.existsSync(base)).toBe(false);
    expect(realHomeMarks()).toEqual(before);
    expect(process.env).toEqual(envBefore);
  });

  it('demo ignores git and hook variables from the caller and puts them back', async () => {
    const hostile = {
      GIT_AUTHOR_NAME: 'Mallory', GIT_AUTHOR_EMAIL: 'mallory@example.test', GIT_COMMITTER_NAME: 'Mallory',
      GIT_COMMITTER_EMAIL: 'mallory@example.test', GIT_DIR: path.join(os.tmpdir(), 'no-such-git-dir'),
      GIT_WORK_TREE: path.join(os.tmpdir(), 'no-such-work-tree'), HARNESS_HOOK_IMPL: 'nothing', HARNESS_ALLOW_PROTECTED: '1',
    };
    Object.assign(process.env, hostile);
    let base: string | null = null;
    try {
      const envBefore = { ...process.env };
      const seen: Array<Record<string, string | undefined>> = [];
      const io = {
        out: () => seen.push(Object.fromEntries(Object.keys(hostile).map((k) => [k, process.env[k]]))),
        err: () => {},
      };
      const r = await runDemo({ keep: true, serve: false, open: false, io });
      base = path.dirname(r.remote);
      for (const vars of seen) expect(Object.values(vars).every((v) => v === undefined), JSON.stringify(vars)).toBe(true);
      expect(process.env).toEqual(envBefore);
      // Read the history once the caller's variables are gone again (they would aim this git at GIT_DIR too).
      for (const k of Object.keys(hostile)) delete process.env[k];
      for (const store of r.machines) expect(teamGit(store, 'log', '--format=%an <%ae> / %cn <%ce>')).not.toMatch(/Mallory/);
    } finally {
      for (const k of Object.keys(hostile)) delete process.env[k];
      if (base) fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it('demo removes its temp folder when a step fails', async () => {
    let base: string | null = null;
    let count = 0;
    const io = {
      out: () => {
        base ??= baseOf();
        if (++count === 4) throw new Error('the terminal went away');
      },
      err: () => {},
    };
    await expect(runDemo({ keep: false, serve: false, open: false, io })).rejects.toThrow(/terminal went away/);
    expect(base).not.toBeNull();
    expect(fs.existsSync(base!)).toBe(false);
  });

  it('a failed sync with --keep keeps the folder, says where, and restores the environment', async () => {
    const envBefore = { ...process.env };
    let base: string | null = null;
    const err: string[] = [];
    const io = {
      out: (s: string) => {
        base ??= baseOf();
        // The team remote goes away before Ada's last steps, so her final sync fails.
        if (/Ben released DEMO-2/.test(s)) fs.renameSync(path.join(base!, 'team.git'), path.join(base!, 'team.git.gone'));
      },
      err: (s: string) => err.push(s),
    };
    try {
      await expect(runDemo({ keep: true, serve: false, open: false, io })).rejects.toThrow(/could not sync with the practice remote/);
      expect(fs.existsSync(base!)).toBe(true);
      expect(err.join('\n')).toContain(`The demo kept the practice team in ${base}.`);
      expect(process.env).toEqual(envBefore);
    } finally {
      if (base) fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it('serves the board on Ada\'s machine with DEMO-1 done and DEMO-2 ready, then closes and cleans up', async () => {
    const envBefore = { ...process.env };
    const opened: string[] = [];
    const { io, lines } = recorder();
    const r = await runDemo({ keep: false, serve: true, open: true, io, port: 0, opener: (url) => opened.push(url) });
    const base = path.dirname(r.remote);
    try {
      expect(r.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/#\/project\/example\.test\/demo\/shop$/);
      expect(opened).toEqual([r.url]);
      // The url ends the line: a trailing period would become part of the link in a terminal (final review M10).
      expect(lines).toContain(`The board for Ada's machine is serving at ${r.url}`);
      const res = await fetch(new URL('/api/snapshot', r.url!), { headers: { 'X-Harness-Board': '1' } });
      expect(res.status).toBe(200);
      const snap = (await res.json()) as { cards: Array<{ id: string; status: string }> };
      expect(snap.cards.find((c) => c.id === 'DEMO-1')?.status).toBe('done');
      expect(snap.cards.find((c) => c.id === 'DEMO-2')?.status).toBe('ready');
      expect(fs.existsSync(base)).toBe(true);
    } finally {
      await r.close();
    }
    expect(fs.existsSync(base)).toBe(false);
    expect(process.env).toEqual(envBefore);
    await expect(fetch(new URL('/api/snapshot', r.url!), { headers: { 'X-Harness-Board': '1' } })).rejects.toThrow();
  });

  it('harness demo --no-open serves the board without a browser until Ctrl+C, then cleans up', async () => {
    const envBefore = { ...process.env };
    const listeners = process.listenerCount('SIGINT');
    const out: string[] = [];
    const err: string[] = [];
    let base: string | null = null;
    const code = await main(['demo', '--no-open'], process.env, {
      out: (s) => {
        base ??= baseOf();
        out.push(s);
        if (/Press Ctrl\+C/.test(s)) setImmediate(() => process.emit('SIGINT'));
      },
      err: (s) => err.push(s),
    });
    expect(code, err.join('\n')).toBe(0);
    const text = out.join('\n');
    expect(text).toMatch(/DEMO-1 is done/);
    expect(text).toMatch(/The board for Ada's machine is serving at http:\/\/127\.0\.0\.1:\d+\/#\/project\//);
    expect(err.join('\n')).toBe('');
    expect(fs.existsSync(base!)).toBe(false);
    expect(process.env).toEqual(envBefore);
    expect(process.listenerCount('SIGINT')).toBe(listeners);
  });

  it('closing the terminal (SIGHUP) stops the served demo board and cleans up, like Ctrl+C (final wave B12)', async () => {
    const listeners = ['SIGHUP', 'SIGINT', 'SIGTERM'].map((sig) => process.listenerCount(sig));
    let base: string | null = null;
    const err: string[] = [];
    const code = await main(['demo', '--no-open'], process.env, {
      out: (s) => {
        base ??= baseOf();
        if (/Press Ctrl\+C/.test(s)) setImmediate(() => process.emit('SIGHUP'));
      },
      err: (s) => err.push(s),
    });
    expect(code, err.join('\n')).toBe(0);
    expect(fs.existsSync(base!)).toBe(false);
    expect(['SIGHUP', 'SIGINT', 'SIGTERM'].map((sig) => process.listenerCount(sig))).toEqual(listeners);
  }, 60_000);

  it('Ctrl+C in the middle of the story stops it, removes the folder and restores the environment', async () => {
    const envBefore = { ...process.env };
    const listeners = process.listenerCount('SIGINT');
    const out: string[] = [];
    const err: string[] = [];
    let base: string | null = null;
    const code = await main(['demo', '--no-open'], process.env, {
      out: (s) => {
        base ??= baseOf();
        out.push(s);
        if (/Ben joined/.test(s)) process.emit('SIGINT');
      },
      err: (s) => err.push(s),
    });
    expect(code).toBe(130);
    expect(err.join('\n')).toMatch(/Stopped the demo before the story finished\./);
    expect(out.join('\n')).not.toMatch(/Ada started DEMO-1/);
    noStack(err.join('\n'));
    expect(fs.existsSync(base!)).toBe(false);
    expect(process.env).toEqual(envBefore);
    expect(process.listenerCount('SIGINT')).toBe(listeners);
  });

  it('harness demo refuses unknown flags', async () => {
    const err: string[] = [];
    const code = await main(['demo', '--nope'], process.env, { out: () => {}, err: (s) => err.push(s) });
    expect(code).toBe(2);
    expect(err.join('\n')).toMatch(/harness demo \[--keep\] \[--no-open\]/);
  });
});
