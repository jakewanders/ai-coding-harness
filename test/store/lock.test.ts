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
    if (!fs.existsSync(distLock)) {
      const b = spawnSync('npm', ['run', 'build'], { cwd: root, encoding: 'utf8' });
      expect(b.status, b.stderr).toBe(0);
    }
    const dir = makeTmpDir('lock-mp');
    const lockFile = path.join(dir, 'w.lock');
    const out = path.join(dir, 'out.txt');
    const script = `
      const [lib, lockFile, out] = process.argv.slice(1);
      const { withLock } = await import(lib);
      const fs = await import('node:fs');
      const line = String(process.pid).padEnd(40, 'x') + '\\n';
      for (let i = 0; i < 50; i++) {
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
    const runs = Array.from({ length: 4 }, () =>
      new Promise<number | null>((resolve) => {
        const c = spawn(
          process.execPath,
          ['--input-type=module', '-e', script, distLock, lockFile, out],
          { stdio: 'inherit' },
        );
        c.on('close', resolve);
      }),
    );
    const codes = await Promise.all(runs);
    expect(codes).toEqual([0, 0, 0, 0]);
    const lines = fs.readFileSync(out, 'utf8').split('\n').filter(Boolean);
    expect(lines).toHaveLength(200);
    for (const l of lines) expect(l).toMatch(/^\d+x+$/);
    expect(fs.existsSync(lockFile)).toBe(false);
  });
});
