import fs from 'node:fs';
import path from 'node:path';
import { git } from './exec.js';

/**
 * The main checkout of the repo at `root`: git lists it first. From inside a unit's worktree this is
 * still the original checkout, so worktrees never nest inside each other.
 */
export function mainCheckout(root: string): string {
  return listWorktrees(root)[0] ?? root;
}

/**
 * The folder that holds a repo's unit worktrees: `worktree_dir` resolved against the main checkout,
 * or by default one container beside it, `../<repo>.worktrees`.
 */
export function worktreeContainer(main: string, configured?: string): string {
  return configured ? path.resolve(main, configured) : path.join(path.dirname(main), `${path.basename(main)}.worktrees`);
}

/** A unit's worktree: `<container>/<id>`. */
export function worktreePathFor(main: string, id: string, configured?: string): string {
  return path.join(worktreeContainer(main, configured), id);
}

/** The container's path relative to the main checkout when it lies inside it, else null. */
export function insideCheckout(main: string, container: string): string | null {
  const rel = path.relative(main, container);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : null;
}

/** Why `container` can't hold worktrees, or null when it can: not the checkout itself, not inside `.git`. */
export function containerProblem(main: string, container: string): string | null {
  if (path.resolve(container) === path.resolve(main)) return 'worktree_dir is the repo root itself';
  const rel = insideCheckout(main, container);
  if (rel !== null && (rel === '.git' || rel.startsWith('.git/'))) return 'worktree_dir is inside .git';
  return null;
}

/**
 * Keep an in-repo container out of `git status` and file listings: add `/<rel>/` to the repo's
 * `info/exclude`, which is local to this clone and never committed. Idempotent.
 */
export function excludeFromGit(main: string, rel: string): { ok: boolean; error?: string } {
  const r = git(['rev-parse', '--git-common-dir'], main);
  if (!r.ok) return { ok: false, error: r.stderr };
  const file = path.join(path.resolve(main, r.stdout.trim()), 'info', 'exclude');
  const line = `/${rel}/`;
  try {
    const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    if (current.split('\n').some((l) => l.trim() === line)) return { ok: true };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const sep = current === '' || current.endsWith('\n') ? '' : '\n';
    fs.appendFileSync(file, `${sep}# harness unit worktrees\n${line}\n`);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export function branchExists(root: string, name: string): boolean {
  return git(['show-ref', '--verify', '--quiet', `refs/heads/${name}`], root).ok;
}

export function refExists(root: string, ref: string): boolean {
  return git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], root).ok;
}

/** Create `name` from `base` or check it out if it exists. Returns whether it was created. */
export function createOrCheckoutBranch(root: string, name: string, base: string): { ok: boolean; created: boolean; error?: string } {
  if (branchExists(root, name)) {
    const r = git(['checkout', '-q', name], root);
    return { ok: r.ok, created: false, ...(r.ok ? {} : { error: r.stderr }) };
  }
  const r = git(['checkout', '-q', '-b', name, base], root);
  return { ok: r.ok, created: true, ...(r.ok ? {} : { error: r.stderr }) };
}

/** Add a worktree at `dir` on `branch`, creating the branch from `base` when needed. */
export function addWorktree(root: string, dir: string, branch: string, base: string): { ok: boolean; error?: string } {
  const args = branchExists(root, branch) ? ['worktree', 'add', dir, branch] : ['worktree', 'add', '-b', branch, dir, base];
  const r = git(args, root);
  return r.ok ? { ok: true } : { ok: false, error: r.stderr || r.stdout };
}

export function listWorktrees(root: string): string[] {
  const r = git(['worktree', 'list', '--porcelain'], root);
  if (!r.ok) return [];
  return r.stdout.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice('worktree '.length));
}

export function removeWorktree(root: string, dir: string): { ok: boolean; error?: string } {
  const registered = listWorktrees(root).some((w) => path.resolve(w) === path.resolve(dir));
  if (registered) {
    const r = git(['worktree', 'remove', '--force', dir], root);
    if (!r.ok) return { ok: false, error: r.stderr };
  } else if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  git(['worktree', 'prune'], root);
  return { ok: true };
}

/** Is `branch` fully contained in `into`? */
export function isMerged(root: string, branch: string, into: string): boolean {
  return git(['merge-base', '--is-ancestor', branch, into], root).ok;
}

export function deleteBranch(root: string, name: string, force = false): { ok: boolean; error?: string } {
  const r = git(['branch', force ? '-D' : '-d', name], root);
  return r.ok ? { ok: true } : { ok: false, error: r.stderr };
}
