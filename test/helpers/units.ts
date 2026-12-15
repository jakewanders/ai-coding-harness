import type { ToolContext } from '../../src/registry/tools.js';
import type { EventDraft } from '../../src/store/events.js';
import type { StageName, UnitState } from '../../src/store/state.js';
import { workdirPath } from '../../src/store/local.js';
import { loadUnit, record, toolNamespace, type LoadedUnit, type NamespaceContext } from '../../src/store/units.js';

/** The unit's local working directory. Not created. */
export function unitDirFor(ctx: NamespaceContext, id: string): string {
  return workdirPath(ctx.env, toolNamespace(ctx), id);
}

/** The unit as replayed from the store (read-only). Throws when it does not exist. */
export function loaded(ctx: ToolContext, id: string): LoadedUnit {
  const unit = loadUnit(ctx, id, { materialize: false });
  if (!unit) throw new Error(`test: unit ${id} not found`);
  return unit;
}

/** Replayed state of a unit. */
export function stateOf(ctx: ToolContext, id: string): UnitState {
  return loaded(ctx, id).state;
}

/** Record setup events on a unit, optionally at a given time. */
export function seed(ctx: ToolContext, id: string, drafts: EventDraft[], at?: string): UnitState {
  const c = at ? { ...ctx, now: () => new Date(at) } : ctx;
  return record(c, loaded(ctx, id), drafts).state;
}

/** Move a unit to `stage` the way the engine does (stage.advanced: timers, cycle on review re-entry). */
export function moveTo(ctx: ToolContext, id: string, stage: StageName, at?: string): UnitState {
  return seed(ctx, id, [{ type: 'stage.advanced', data: { to: stage } }], at);
}

export const evidence = (rec: UnitState['evidence'][number]): EventDraft => ({ type: 'evidence.recorded', data: { record: rec } });
export const run = (r: UnitState['runs'][number]): EventDraft => ({ type: 'run.recorded', data: { run: r } });
export const pr = (p: NonNullable<UnitState['pr']>): EventDraft => ({ type: 'pr.recorded', data: { pr: p } });
export const setKind = (value: UnitState['kind']): EventDraft => ({ type: 'field.set', data: { field: 'kind', value } });
