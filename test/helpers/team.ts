import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ensureStore } from '../../src/store/log.js';
import { makeTmpDir } from './tmp.js';

/** Run git in `cwd` with no system config; throws with stderr on failure. */
export function teamGit(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed in ${cwd}: ${r.stderr}`);
  return r.stdout.trim();
}

/**
 * A team: a bare remote (a local folder, never the network) holding a store made by ensureStore, and `n` clones of
 * it, machine i with user.email `m<i>@example.test`.
 */
export function makeTeam(n: number): { remote: string; machines: string[] } {
  const base = makeTmpDir('team');
  const remote = path.join(base, 'team.git');
  teamGit(base, 'init', '-q', '--bare', '-b', 'main', remote);
  const seed = path.join(base, 'seed');
  ensureStore(seed);
  teamGit(seed, 'remote', 'add', 'origin', remote);
  teamGit(seed, 'push', '-q', 'origin', 'refs/heads/main:refs/heads/main');
  const machines: string[] = [];
  for (let i = 1; i <= n; i++) {
    const dir = path.join(base, `m${i}`);
    teamGit(base, 'clone', '-q', remote, dir);
    teamGit(dir, 'config', 'user.email', `m${i}@example.test`);
    teamGit(dir, 'config', 'user.name', `Machine ${i}`);
    machines.push(dir);
  }
  fs.rmSync(seed, { recursive: true, force: true });
  return { remote, machines };
}

/** A file a teammate commits: content, null to delete, a symlink, an executable, or content staged by path only. */
export type TeammateFile = string | null | { link: string } | { exec: string } | { indexOnly: string };

/**
 * Commit files in a scratch clone of `remote` exactly as given, with plain git, and push them: what a teammate's
 * hand edit (or another tool) puts on the remote. `files` maps a path to its content, or to `{ link }` for a
 * symlink, `{ exec }` for an executable, null to delete, or `{ indexOnly }` to stage the path exactly as spelled
 * without the working tree (a case variant, which a case-insensitive filesystem would fold into the existing folder).
 */
export function teammatePushes(
  remote: string,
  files: Record<string, TeammateFile>,
  opts: { author?: string; email?: string; message?: string } = {},
): string {
  const dir = makeTmpDir('teammate');
  teamGit(dir, 'clone', '-q', remote, 'c');
  const c = path.join(dir, 'c');
  for (const [rel, v] of Object.entries(files)) {
    const abs = path.join(c, rel);
    if (v === null) {
      teamGit(c, 'rm', '-q', '-r', '--', rel);
      continue;
    }
    if (typeof v === 'object' && 'indexOnly' in v) {
      const blob = spawnSync('git', ['hash-object', '-w', '--stdin'], { cwd: c, input: v.indexOnly, encoding: 'utf8' }).stdout.trim();
      teamGit(c, 'update-index', '--add', '--cacheinfo', `100644,${blob},${rel}`);
      continue;
    }
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    if (typeof v === 'string') fs.writeFileSync(abs, v);
    else if ('link' in v) fs.symlinkSync(v.link, abs);
    else fs.writeFileSync(abs, v.exec, { mode: 0o755 });
    teamGit(c, 'add', '-f', '--', rel);
  }
  teamGit(
    c, '-c', `user.name=${opts.author ?? 'Tess Mate'}`, '-c', `user.email=${opts.email ?? 'tess@example.test'}`,
    '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', opts.message ?? 'hand edit',
  );
  teamGit(c, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  return teamGit(c, 'rev-parse', 'HEAD');
}
