import fs from 'node:fs';
import path from 'node:path';
import { currentBranch } from '../git/exec.js';
import type { ToolContext } from '../registry/tools.js';
import { unitFromBranch } from './ids.js';
import { unitDir } from './paths.js';
import { readState, type UnitState } from './state.js';
import { namespaceFor } from './unit-store.js';

// The event-backed facade. loadUnit, listUnitIds and LoadedUnit below are the
// old state.json versions still used by tools; the facade's live in unit-store.ts.
export { namespaceFor };
export {
  actorOf,
  createUnit,
  record,
  ScreenError,
  screenOutgoing,
  type LoadNotes,
  type LoadOptions,
  type UnitCreatedData,
} from './unit-store.js';

export function unitDirFor(ctx: ToolContext, id: string): string {
  return unitDir(ctx.vault, namespaceFor(ctx.cwd), id);
}

/** @deprecated Task 8-10: use listUnitIds from unit-store.ts. Ids of every unit with a state.json, sorted. */
export function listUnitIds(vault: string, ns: string): string[] {
  const dir = path.join(vault, ns, 'units');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(dir, e.name, 'state.json')))
    .map((e) => e.name)
    .sort();
}

/** @deprecated Task 8-10: use LoadedUnit from unit-store.ts. */
export interface LoadedUnit {
  id: string;
  dir: string;
  state: UnitState;
}

/** @deprecated Task 8-10: use loadUnit from unit-store.ts. Load a unit's state.json, or null when absent. */
export function loadUnit(ctx: ToolContext, id: string): LoadedUnit | null {
  const dir = unitDirFor(ctx, id);
  if (!fs.existsSync(path.join(dir, 'state.json'))) return null;
  return { id, dir, state: readState(dir) };
}

/** Unit id implied by the checked-out branch, or null. */
export function unitFromCwd(ctx: ToolContext): string | null {
  const branch = currentBranch(ctx.cwd);
  if (!branch) return null;
  return unitFromBranch(branch, listUnitIds(ctx.vault, namespaceFor(ctx.cwd)));
}

/** Resolve `id` when given, else the branch-implied unit. */
export function resolveUnit(ctx: ToolContext, id?: string | null): LoadedUnit | null {
  const resolved = id ?? unitFromCwd(ctx);
  return resolved ? loadUnit(ctx, resolved) : null;
}

/** Pinned source text for a unit, or null when nothing was pinned. */
export function readSource(dir: string): string | null {
  const file = path.join(dir, 'source.md');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
}
