/** Committer for commits the engine rewrites (rebase): never needs a git identity on the machine. */
export declare const STORE_BOT: {
    name: string;
    email: string;
};
/**
 * The environment for git in the store: no system config, the store config above appended after any entries the
 * caller's environment already has, and attributes read from the empty tree instead of the working tree.
 * `config` overrides or adds entries.
 */
export declare function storeEnv(config?: Array<[string, string]>): NodeJS.ProcessEnv;
/** The rebase state folder git left in the store, or null. */
export declare function rebaseState(root: string): string | null;
/**
 * The ref readers read the store from: the checked-out branch. While a rebase runs (or after one was interrupted)
 * HEAD is detached on half-rebased history, but the branch still points at every local commit, so readers use it.
 */
export declare function storeRef(root: string): string;
/** The store's branch name (`main` by default), for sync. */
export declare function storeBranch(root: string): string;
/** Written by sync just before it rebases and removed after: only a rebase harness started is ever undone (R76). */
export declare const rebaseMarkerFile: (root: string) => string;
/**
 * Why `root` is not a team store, or null when it is: a store is the top of its own git repository (its `.git` is a
 * folder right in it) with harness-team.yaml in it. Nothing repairing or destructive runs anywhere else, so a
 * mis-set HARNESS_VAULT can never cost a project repo its work (R76). Filesystem checks only: no git spawn.
 */
export declare function storeProblem(root: string): string | null;
/**
 * Put the store back on its branch before anything commits, under the write lock. Only a rebase that sync started
 * (its marker is there) is undone: abort returns the branch to its tip before the rebase, so nothing on it is lost,
 * and the incoming commits stay fetched for the next sync. Anything else (a rebase or a detached HEAD harness did
 * not cause) is refused with what to do, and left exactly as it is. Throws, so nothing is ever committed on a
 * detached HEAD. The caller has checked storeProblem.
 */
export declare function repairStore(root: string): void;
/**
 * Unstage entries that are not in HEAD (closing review m6): a crash between `git add` and `git commit` leaves them,
 * and rebase refuses a dirty index. The files stay where they are. The caller holds the write lock.
 */
export declare function resetStagedAdds(root: string): void;
