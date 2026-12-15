import type { ToolContext } from '../registry/tools.js';
import type { EventDraft } from './events.js';
import type { NamespaceContext } from './unit-store.js';
import { type LoadOptions, type LoadedUnit } from './unit-store.js';
export { actorOf, canWrite, claimUnit, createUnit, listUnitIds, loadUnit, namespaceFor, record, recordLedger, requireClaim, toolNamespace, unreadableUnit, ScreenError, screenOutgoing, type ClaimOutcome, type LoadedUnit, type LoadNotes, type LoadOptions, type NamespaceContext, type NewUnit, type RecordOptions, type UnitCreatedData, } from './unit-store.js';
/** The unit's local working directory (where its shared docs are materialized). Not created. */
export declare function unitDirFor(ctx: NamespaceContext, id: string): string;
/** Unit id implied by the checked-out branch, or null. */
export declare function unitFromCwd(ctx: NamespaceContext & Pick<ToolContext, 'vault'>): string | null;
/** Resolve `id` when given, else the branch-implied unit. */
export declare function resolveUnit(ctx: ToolContext, id?: string | null, opts?: LoadOptions): LoadedUnit | null;
/** A history.note draft: one line of the unit's running history. */
export declare function note(text: string): EventDraft;
/** Pinned source text for a unit, or null when nothing was pinned. */
export declare function readSource(dir: string): string | null;
/**
 * Write shared docs (name -> content) into a unit's working directory, then run
 * `fn` (which records events, capturing them). If `fn` throws, for example on a
 * screen refusal, the previous contents are put back so the refused text is not
 * captured by a later write.
 */
export declare function withDocs<T>(dir: string, docs: Record<string, string>, fn: () => T): T;
