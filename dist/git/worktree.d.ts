/**
 * The main checkout of the repo at `root`: git lists it first. From inside a unit's worktree this is
 * still the original checkout, so worktrees never nest inside each other.
 */
export declare function mainCheckout(root: string): string;
/**
 * The folder that holds a repo's unit worktrees: `worktree_dir` resolved against the main checkout,
 * or by default one container beside it, `../<repo>.worktrees`.
 */
export declare function worktreeContainer(main: string, configured?: string): string;
/** A unit's worktree: `<container>/<id>`. */
export declare function worktreePathFor(main: string, id: string, configured?: string): string;
/** The container's path relative to the main checkout when it lies inside it, else null. */
export declare function insideCheckout(main: string, container: string): string | null;
/** Why `container` can't hold worktrees, or null when it can: not the checkout itself, not inside `.git`. */
export declare function containerProblem(main: string, container: string): string | null;
/**
 * Keep an in-repo container out of `git status` and file listings: add `/<rel>/` to the repo's
 * `info/exclude`, which is local to this clone and never committed. Idempotent.
 */
export declare function excludeFromGit(main: string, rel: string): {
    ok: boolean;
    error?: string;
};
export declare function branchExists(root: string, name: string): boolean;
export declare function refExists(root: string, ref: string): boolean;
/** Create `name` from `base` or check it out if it exists. Returns whether it was created. */
export declare function createOrCheckoutBranch(root: string, name: string, base: string): {
    ok: boolean;
    created: boolean;
    error?: string;
};
/** Add a worktree at `dir` on `branch`, creating the branch from `base` when needed. */
export declare function addWorktree(root: string, dir: string, branch: string, base: string): {
    ok: boolean;
    error?: string;
};
export declare function listWorktrees(root: string): string[];
export declare function removeWorktree(root: string, dir: string): {
    ok: boolean;
    error?: string;
};
/** Is `branch` fully contained in `into`? */
export declare function isMerged(root: string, branch: string, into: string): boolean;
export declare function deleteBranch(root: string, name: string, force?: boolean): {
    ok: boolean;
    error?: string;
};
