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
/**
 * Put the store back on its branch before anything commits, under the write lock. A rebase state left behind (the
 * process was killed, or it stopped) is aborted, which returns the branch to its tip before the rebase: nothing on
 * it is lost, and the incoming commits stay fetched for the next sync. A HEAD detached on a commit the branch
 * already contains is reattached. Throws when the store cannot be put back safely, so nothing is ever committed on
 * a detached HEAD.
 */
export declare function repairStore(root: string): void;
/**
 * Unstage entries that are not in HEAD (closing review m6): a crash between `git add` and `git commit` leaves them,
 * and rebase refuses a dirty index. The files stay where they are. The caller holds the write lock.
 */
export declare function resetStagedAdds(root: string): void;
