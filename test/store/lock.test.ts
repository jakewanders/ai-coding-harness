import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LockTimeoutError, withLock } from '../../src/store/lock.js';
import { makeTmpDir } from '../helpers/tmp.js';

const root = path.resolve(__dirname, '../..');
const distLock = path.join(root, 'dist/store/lock.js');

function deadPid(): number {
  const r = spawnSync(process.execPath, ['-e', '']);
  return r.pid ?? 999_999;
}

function ensureDist(): void {
  if (!fs.existsSync(distLock)) {
    const b = spawnSync('npm', ['run', 'build'], { cwd: root, encoding: 'utf8' });
    expect(b.status, b.stderr).toBe(0);
  }
}

const writerScript = `
  const [lib, lockFile, out, n] = process.argv.slice(1);
  const { withLock } = await import(lib);
  const fs = await import('node:fs');
  const line = String(process.pid).padEnd(40, 'x') + '\\n';
  for (let i = 0; i < Number(n); i++) {
    withLock(lockFile, () => {
      const fd = fs.openSync(out, 'a');
      const half = Math.floor(line.length / 2);
      fs.writeSync(fd, line.slice(0, half));
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
      fs.writeSync(fd, line.slice(half));
      fs.closeSync(fd);
    }, { waitMs: 15000 });
  }
`;

function runWriter(lockFile: string, out: string, n: number): Promise<number | null> {
  return new Promise((resolve) => {
    const c = spawn(
      process.execPath,
      ['--input-type=module', '-e', writerScript, distLock, lockFile, out, String(n)],
      { stdio: 'inherit' },
    );
    c.on('close', resolve);
  });
}

describe('withLock', () => {
  it('runs fn and removes the lock', () => {
    const file = path.join(makeTmpDir('lock'), 'a.lock');
    const out = withLock(file, () => {
      expect(fs.existsSync(file)).toBe(true);
      return 42;
    });
    expect(out).toBe(42);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('removes the lock when fn throws', () => {
    const file = path.join(makeTmpDir('lock'), 'a.lock');
    expect(() => withLock(file, () => { throw new Error('boom'); })).toThrow('boom');
    expect(fs.existsSync(file)).toBe(false);
  });

  it('breaks a stale lock', () => {
    const file = path.join(makeTmpDir('lock'), 'a.lock');
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, at: Date.now() - 120_000 }));
    expect(withLock(file, () => 'ok', { staleMs: 60_000, waitMs: 500 })).toBe('ok');
  });

  it('breaks an unparseable lock once it is older than staleMs', () => {
    const file = path.join(makeTmpDir('lock'), 'a.lock');
    fs.writeFileSync(file, '{"pid":');
    const old = new Date(Date.now() - 120_000);
    fs.utimesSync(file, old, old);
    expect(withLock(file, () => 'ok', { staleMs: 60_000, waitMs: 500 })).toBe('ok');
  });

  it('breaks a lock whose pid is dead', () => {
    const file = path.join(makeTmpDir('lock'), 'a.lock');
    fs.writeFileSync(file, JSON.stringify({ pid: deadPid(), at: Date.now() }));
    expect(withLock(file, () => 'ok', { waitMs: 500 })).toBe('ok');
  });

  it('times out on a live fresh lock, naming the file and holder pid', () => {
    const file = path.join(makeTmpDir('lock'), 'a.lock');
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, at: Date.now() }));
    let err: unknown;
    try {
      withLock(file, () => 'no', { waitMs: 100 });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(LockTimeoutError);
    expect((err as Error).message).toContain(file);
    expect((err as Error).message).toContain(String(process.pid));
    expect(fs.existsSync(file)).toBe(true);
  });

  it('serializes concurrent writers across processes', async () => {
    ensureDist();
    const dir = makeTmpDir('lock-mp');
    const lockFile = path.join(dir, 'w.lock');
    const out = path.join(dir, 'out.txt');
    const codes = await Promise.all(Array.from({ length: 4 }, () => runWriter(lockFile, out, 50)));
    expect(codes).toEqual([0, 0, 0, 0]);
    const lines = fs.readFileSync(out, 'utf8').split('\n').filter(Boolean);
    expect(lines).toHaveLength(200);
    for (const l of lines) expect(l).toMatch(/^\d+x+$/);
    expect(fs.existsSync(lockFile)).toBe(false);
  });

  it('breaking a stale lock is exclusive across processes', async () => {
    ensureDist();
    for (let round = 0; round < 3; round++) {
      const dir = makeTmpDir('lock-stale');
      const lockFile = path.join(dir, 'w.lock');
      const out = path.join(dir, 'out.txt');
      fs.writeFileSync(lockFile, JSON.stringify({ pid: deadPid(), at: Date.now() - 120_000 }));
      const codes = await Promise.all(Array.from({ length: 4 }, () => runWriter(lockFile, out, 25)));
      expect(codes).toEqual([0, 0, 0, 0]);
      const lines = fs.readFileSync(out, 'utf8').split('\n').filter(Boolean);
      expect(lines).toHaveLength(100);
      for (const l of lines) expect(l).toMatch(/^\d+x+$/);
      expect(fs.existsSync(lockFile)).toBe(false);
    }
  });

  it('release does not remove a lock another process now holds', () => {
    const file = path.join(makeTmpDir('lock'), 'a.lock');
    const foreign = JSON.stringify({ pid: process.pid, at: Date.now(), other: true });
    withLock(file, () => {
      fs.writeFileSync(file, foreign); // someone broke our lock and took it
    });
    expect(fs.readFileSync(file, 'utf8')).toBe(foreign);
  });

  it('lock content is stamped at acquisition time', async () => {
    ensureDist();
    const dir = makeTmpDir('lock-at');
    const lockFile = path.join(dir, 'w.lock');
    const script = `
      const { withLock } = await import(process.argv[1]);
      withLock(process.argv[2], () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400));
    `;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script, distLock, lockFile], {
      stdio: 'inherit',
    });
    const closed = new Promise((r) => child.on('close', r));
    while (!fs.existsSync(lockFile)) await new Promise((r) => setTimeout(r, 5));
    const waitStart = Date.now();
    let at = 0;
    withLock(lockFile, () => {
      at = (JSON.parse(fs.readFileSync(lockFile, 'utf8')) as { at: number }).at;
    }, { waitMs: 5000 });
    await closed;
    expect(at).toBeGreaterThanOrEqual(waitStart + 200);
  });
});
