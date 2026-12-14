import type { ToolContext } from '../registry/tools.js';
import { type UnitState } from './state.js';
import { namespaceFor } from './unit-store.js';
export { namespaceFor };
export { actorOf, createUnit, record, ScreenError, screenOutgoing, type LoadNotes, type LoadOptions, type UnitCreatedData, } from './unit-store.js';
export declare function unitDirFor(ctx: ToolContext, id: string): string;
/** @deprecated Task 8-10: use listUnitIds from unit-store.ts. Ids of every unit with a state.json, sorted. */
export declare function listUnitIds(vault: string, ns: string): string[];
/** @deprecated Task 8-10: use LoadedUnit from unit-store.ts. */
export interface LoadedUnit {
    id: string;
    dir: string;
    state: UnitState;
}
/** @deprecated Task 8-10: use loadUnit from unit-store.ts. Load a unit's state.json, or null when absent. */
export declare function loadUnit(ctx: ToolContext, id: string): LoadedUnit | null;
/** Unit id implied by the checked-out branch, or null. */
export declare function unitFromCwd(ctx: ToolContext): string | null;
/** Resolve `id` when given, else the branch-implied unit. */
export declare function resolveUnit(ctx: ToolContext, id?: string | null): LoadedUnit | null;
/** Pinned source text for a unit, or null when nothing was pinned. */
export declare function readSource(dir: string): string | null;
