import fs from 'node:fs';
import path from 'node:path';
import { git } from '../git/exec.js';

/** git's empty tree: an attribute source with no attributes in it. */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/** Committer for commits the engine rewrites (rebase): never needs a git identity on the machine. */
export const STORE_BOT = { name: 'harness', email: 'harness@localhost' };

/**
 * Config every git command in the store runs with. No detached gc or maintenance: it can outlive the command and
 * race a rebase or a test's teardown (Task 13 carry). No attributes from anywhere: a teammate's `.gitattributes`
 * (refused on sync, R73) or a global attributes file must never filter an event blob.
 */
const STORE_CONFIG: Array<[string, string]> = [
  ['gc.auto', '0'],
  ['maintenance.auto', 'false'],
  ['core.attributesFile', '/dev/null'],
];

/**
 * The environment for git in the store: no system config, the store config above appended after any entries the
 * caller's environment already has, and attributes read from the empty tree instead of the working tree.
 * `config` overrides or adds entries.
 */
export function storeEnv(config: Array<[string, string]> = []): NodeJS.ProcessEnv {
  const base = Number.parseInt(process.env.GIT_CONFIG_COUNT ?? '0', 10);
  const start = Number.isFinite(base) && base > 0 ? base : 0;
  const keys = new Map<string, string>([...STORE_CONFIG, ...config]);
  const env: NodeJS.ProcessEnv = { GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_SOURCE: EMPTY_TREE };
  let i = start;
  for (const [key, value] of keys) {
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
    i += 1;
  }
  env.GIT_CONFIG_COUNT = String(i);
  return env;
}

/** The store's `.git` folder, when it is one (a store is never a linked worktree). */
function gitDir(root: string): string {
  return path.join(root, '.git');
}

/** The rebase state folder git left in the store, or null. */
export function rebaseState(root: string): string | null {
  for (const name of ['rebase-merge', 'rebase-apply']) {
    const dir = path.join(gitDir(root), name);
    if (fs.existsSync(dir)) return dir;
  }
  return null;
}

/** The branch a running or interrupted rebase will move, from its state folder; null when there is none. */
function rebasingBranch(root: string): string | null {
  const dir = rebaseState(root);
  if (!dir) return null;
  try {
    const ref = fs.readFileSync(path.join(dir, 'head-name'), 'utf8').trim();
    return ref.startsWith('refs/heads/') ? ref : null;
  } catch {
    return null;
  }
}

/** The branch HEAD names, read from the file; null when HEAD is detached or unreadable. */
function attachedBranch(root: string): string | null {
  try {
    const head = fs.readFileSync(path.join(gitDir(root), 'HEAD'), 'utf8').trim();
    const m = /^ref: (refs\/heads\/\S+)$/.exec(head);
    return m ? m[1]! : null;
  } catch {
    return null;
  }
}

/**
 * The ref readers read the store from: the checked-out branch. While a rebase runs (or after one was interrupted)
 * HEAD is detached on half-rebased history, but the branch still points at every local commit, so readers use it.
 */
export function storeRef(root: string): string {
  return attachedBranch(root) ?? rebasingBranch(root) ?? 'HEAD';
}

/** The store's branch name (`main` by default), for sync. */
export function storeBranch(root: string): string {
  const ref = attachedBranch(root) ?? rebasingBranch(root);
  return ref ? ref.slice('refs/heads/'.length) : 'main';
}

/** Written by sync just before it rebases and removed after: only a rebase harness started is ever undone (R76). */
export const rebaseMarkerFile = (root: string): string => path.join(gitDir(root), 'harness-rebase');

/**
 * Why `root` is not a team store, or null when it is: a store is the top of its own git repository (its `.git` is a
 * folder right in it) with harness-team.yaml in it. Nothing repairing or destructive runs anywhere else, so a
 * mis-set HARNESS_VAULT can never cost a project repo its work (R76). Filesystem checks only: no git spawn.
 */
export function storeProblem(root: string): string | null {
  if (!fs.lstatSync(gitDir(root), { throwIfNoEntry: false })?.isDirectory()) {
    return `${root} is not a team store (it is not the top of its own git repository)`;
  }
  if (!fs.lstatSync(path.join(root, 'harness-team.yaml'), { throwIfNoEntry: false })?.isFile()) {
    return `${root} is not a team store (it has no harness-team.yaml)`;
  }
  return null;
}

/**
 * Put the store back on its branch before anything commits, under the write lock. Only a rebase that sync started
 * (its marker is there) is undone: abort returns the branch to its tip before the rebase, so nothing on it is lost,
 * and the incoming commits stay fetched for the next sync. Anything else (a rebase or a detached HEAD harness did
 * not cause) is refused with what to do, and left exactly as it is. Throws, so nothing is ever committed on a
 * detached HEAD. The caller has checked storeProblem.
 */
export function repairStore(root: string): void {
  const env = storeEnv();
  const marker = rebaseMarkerFile(root);
  const ours = fs.existsSync(marker);
  if (rebaseState(root)) {
    if (!ours) {
      throw new Error(`the team store at ${root} has a rebase in progress that harness did not start: finish it (\`git rebase --continue\`) or abort it (\`git rebase --abort\`) there, then try again`);
    }
    const branch = rebasingBranch(root);
    git(['rebase', '--abort'], root, env);
    if (rebaseState(root)) {
      // abort could not finish (a damaged state folder): drop the state, then go back to the branch, keeping changes
      git(['rebase', '--quit'], root, env);
      if (branch && attachedBranch(root) === null) git(['switch', '-q', branch.slice('refs/heads/'.length)], root, env);
    }
    if (rebaseState(root) || attachedBranch(root) === null) {
      throw new Error(`the team store at ${root} has an interrupted rebase that could not be undone: run \`git rebase --abort\` in it`);
    }
  }
  fs.rmSync(marker, { force: true });
  if (attachedBranch(root) !== null) return;
  const head = git(['rev-parse', '--verify', '-q', 'HEAD^{commit}'], root, env);
  if (!head.ok) return; // no commits yet: nothing is detached
  throw new Error(`the team store at ${root} is not on its branch (HEAD is detached at ${head.stdout.slice(0, 12)}): run \`git switch ${storeBranch(root)}\` in it`);
}

/**
 * Unstage entries that are not in HEAD (closing review m6): a crash between `git add` and `git commit` leaves them,
 * and rebase refuses a dirty index. The files stay where they are. The caller holds the write lock.
 */
export function resetStagedAdds(root: string): void {
  const env = storeEnv();
  const staged = git(['-c', 'core.quotepath=false', 'diff', '--cached', '--name-only', '--diff-filter=A', '-z', 'HEAD'], root, env);
  if (!staged.ok) return;
  const paths = staged.stdout.split('\0').filter(Boolean);
  if (paths.length === 0) return;
  git(['reset', '-q', '--', ...paths], root, { ...env, GIT_LITERAL_PATHSPECS: '1' });
}
