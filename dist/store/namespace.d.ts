import type { ToolContext } from '../registry/tools.js';
/**
 * Repo namespace for the checkout containing `cwd` (or `local/<dir>` outside
 * git; `<dir>` is the folder name slugged, see localDirSegment). With
 * `personalEmail` (team mode), a repo without a usable remote gets
 * `local/<sha256(lowercased email)[0..8]>/<dir>` so teammates' unrelated checkouts don't merge (§7.2).
 */
export declare function namespaceFor(cwd: string, opts?: {
    personalEmail?: string;
}): string;
/** What toolNamespace needs: the checkout, and (for team mode) the config and acting person. */
export type NamespaceContext = Pick<ToolContext, 'cwd' | 'env'> & Partial<Pick<ToolContext, 'config' | 'actor'>>;
/**
 * The namespace tools use for `ctx.cwd`: namespaceFor, made per-person
 * (R15) when `team.remote` is configured.
 */
export declare function toolNamespace(ctx: NamespaceContext): string;
/**
 * canonicalNamespace for a typed `repo` input: throws, naming the rule, when it cannot be a namespace. With the
 * store root, it also throws when the namespace lies inside another namespace's `units/` or `ledger/` folder that
 * holds streams (R72, R74).
 */
export declare function typedNamespace(typed: string, root?: string): string;
