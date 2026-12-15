export interface GitResult {
    ok: boolean;
    stdout: string;
    stderr: string;
}
/**
 * Run git synchronously in `cwd`. Never throws; a missing binary reports ok: false.
 * `env` is merged over `process.env`.
 */
export declare function git(args: string[], cwd: string, env?: NodeJS.ProcessEnv): GitResult;
/** Top-level directory of the checkout containing `cwd`, or null. */
export declare function gitRoot(cwd: string): string | null;
/**
 * Top-level directory of the main checkout. From a linked worktree this is the
 * checkout that owns the repository, not the worktree folder; elsewhere it is
 * gitRoot. Falls back to gitRoot when the common git dir is not a `.git` folder.
 */
export declare function mainCheckoutRoot(cwd: string): string | null;
/** The `origin` remote url, or null when there is no origin. */
export declare function remoteUrl(cwd: string): string | null;
/** Name of the branch currently checked out, or null when detached or not a repo. */
export declare function currentBranch(cwd: string): string | null;
/**
 * Default branch: what origin/HEAD points at, else `main` if it exists, else
 * `master`, else the current branch. Outside a repository returns `main`.
 */
export declare function defaultBranch(cwd: string): string;
