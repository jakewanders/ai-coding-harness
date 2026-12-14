/** @deprecated removed in Task 8 */
export declare function ensureVault(root: string): void;
export declare const UNIT_SUBDIRS: readonly ['reviews', 'runs', 'drafts'];
/**
 * Create `units/<id>` with its reviews, runs and drafts subdirectories.
 * @deprecated removed in Task 8
 */
export declare function ensureUnitDir(vault: string, ns: string, id: string): string;
