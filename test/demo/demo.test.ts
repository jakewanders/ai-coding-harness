import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildSnapshot } from '../../src/board/snapshot.js';
import { main } from '../../src/cli.js';
import { userConfigPath } from '../../src/config/load.js';
import { dotenvPath } from '../../src/config/dotenv.js';
import { runDemo } from '../../src/demo/run.js';
import { cacheRoot, defaultHome, localRoot, vaultRoot } from '../../src/store/paths.js';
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

// Each run drives two machines through about forty git commands and pushes: give it room under a loaded full run.
describe('harness demo', { timeout: 120_000 }, () => {
  it('demo ends with DEMO-1 done and DEMO-2 ready', async () => {
    const { io, lines } = recorder();
    const r = await runDemo({ keep: true, open: false, io });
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
      // Sentence case: no line is shouted.
      for (const line of lines) expect(line).not.toMatch(/^[A-Z ]{6,}$/);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it('demo leaves the real home untouched', async () => {
    const before = realHomeMarks();
    const envBefore = { ...process.env };
    const { io, lines, resolved } = recorder();
    const r = await runDemo({ keep: false, open: false, io });
    const base = path.dirname(r.remote);
    expect(lines.length).toBeGreaterThan(5);
    for (const paths of resolved) {
      for (const p of paths) expect(p.startsWith(base + path.sep), `${p} is outside ${base}`).toBe(true);
    }
    expect(fs.existsSync(base)).toBe(false);
    expect(realHomeMarks()).toEqual(before);
    expect(process.env).toEqual(envBefore);
  });

  it('demo removes its temp folder when a step fails', async () => {
    let base: string | null = null;
    let count = 0;
    const io = {
      out: () => {
        base ??= process.env.HARNESS_HOME ? path.dirname(path.dirname(process.env.HARNESS_HOME)) : null;
        if (++count === 4) throw new Error('the terminal went away');
      },
      err: () => {},
    };
    await expect(runDemo({ keep: false, open: false, io })).rejects.toThrow(/terminal went away/);
    expect(base).not.toBeNull();
    expect(fs.existsSync(base!)).toBe(false);
  });

  it('harness demo --no-open prints the story and exits 0', async () => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await main(['demo', '--no-open'], process.env, { out: (s) => out.push(s), err: (s) => err.push(s) });
    expect(code, err.join('\n')).toBe(0);
    expect(out.join('\n')).toMatch(/DEMO-1 is done/);
    expect(err.join('\n')).toBe('');
  });

  it('harness demo refuses unknown flags', async () => {
    const err: string[] = [];
    const code = await main(['demo', '--nope'], process.env, { out: () => {}, err: (s) => err.push(s) });
    expect(code).toBe(2);
    expect(err.join('\n')).toMatch(/harness demo \[--keep\] \[--no-open\]/);
  });
});
