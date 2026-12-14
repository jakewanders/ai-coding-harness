import type { ToolContext } from '../registry/tools.js';
import { type Actor } from '../team/identity.js';
import { type EventData, type EventDraft } from './events.js';
import { ScreenError, screenOutgoing } from './screen.js';
import type { UnitState } from './state.js';
export { ScreenError, screenOutgoing };
export type UnitCreatedData = EventData<'unit.created'>;
/** What loadUnit could not apply or chose not to overwrite. */
export interface LoadNotes {
    /** Event files or events replay skipped, with the reason. */
    skipped: Array<{
        ref: string;
        reason: string;
    }>;
    /** Docs refused by materialize (symlink or outside the store). */
    rejected: string[];
    /** Docs edited locally and not yet captured, so the store version was not copied in. */
    keptLocal: string[];
}
export interface LoadedUnit {
    id: string;
    /** The unit's local working directory (shared docs materialized here). */
    dir: string;
    state: UnitState;
    ns: string;
    notes?: LoadNotes;
}
/**
 * Repo namespace for the checkout containing `cwd` (or `local/<dir>` outside
 * git; `<dir>` is the folder name slugged, see localDirSegment). With
 * `personalEmail` (team mode), a repo without a usable remote gets
 * `local/<sha256(email)[0..8]>/<dir>` so teammates' unrelated checkouts don't merge (§7.2).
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
/** The acting person: ctx.actor when set, else resolved from git config / HARNESS_IDENTITY. */
export declare function actorOf(ctx: ToolContext): Actor;
/** Ids of every unit under the namespace that has an events/ directory, sorted. */
export declare function listUnitIds(storeRoot: string, ns: string): string[];
export interface LoadOptions {
    /** Copy shared docs into the working directory (default true). False is read-only: replay and local overlay only. */
    materialize?: boolean;
    /** Namespace; defaults to the cwd's. */
    ns?: string;
}
/**
 * Load a unit: read its events in history order, replay them, overlay local
 * data (worktree), and (unless `materialize: false`) materialize shared docs
 * into the working directory. Null when the unit has no events or no unit.created.
 */
export declare function loadUnit(ctx: NamespaceContext & Pick<ToolContext, 'vault'>, id: string, opts?: LoadOptions): LoadedUnit | null;
/**
 * Record events for one ledger entry (`<ns>/ledger/<id>/events`) in one
 * commit, through the same redaction and screen as unit writes. Throws
 * ScreenError (nothing written) on a screen hit.
 */
export declare function recordLedger(ctx: ToolContext, ns: string, ledgerId: string, drafts: EventDraft[], opts?: {
    message?: string;
}): void;
/**
 * Record events for a unit: capture changed shared docs from its working
 * directory, screen everything, append one commit, and return the reloaded
 * unit. Throws ScreenError (nothing written) on a screen hit; a commit failure
 * propagates and leaves the docs uncaptured.
 */
export declare function record(ctx: ToolContext, unit: {
    id: string;
    ns: string;
    dir: string;
}, drafts: EventDraft[], opts?: {
    message?: string;
}): LoadedUnit;
/**
 * Create a unit: unit.created, then any `more` drafts (e.g. a history.note),
 * plus its pinned source.md when given, in one commit. Refuses an existing unit.
 */
export declare function createUnit(ctx: ToolContext, ns: string, id: string, created: UnitCreatedData, source: string | null, more?: EventDraft[]): LoadedUnit;
