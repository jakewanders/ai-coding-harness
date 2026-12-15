import fs from 'node:fs';
import path from 'node:path';
import { currentBranch } from '../git/exec.js';
import type { ToolContext } from '../registry/tools.js';
import type { EventDraft } from './events.js';
import { unitFromBranch } from './ids.js';
import { workdirPath } from './local.js';
import type { NamespaceContext } from './unit-store.js';
import { listUnitIds, loadUnit, toolNamespace, type LoadOptions, type LoadedUnit } from './unit-store.js';

// Unit lookups for tools. Everything reads and writes through the event-backed
// facade in unit-store.ts; this module only adds branch-based resolution.
export {
  actorOf,
  canWrite,
  claimUnit,
  createUnit,
  listUnitIds,
  loadUnit,
  namespaceFor,
  record,
  recordLedger,
  requireClaim,
  toolNamespace,
  unreadableUnit,
  ScreenError,
  screenOutgoing,
  type ClaimOutcome,
  type LoadedUnit,
  type LoadNotes,
  type LoadOptions,
  type NamespaceContext,
  type NewUnit,
  type RecordOptions,
  type UnitCreatedData,
} from './unit-store.js';

/** The unit's local working directory (where its shared docs are materialized). Not created. */
export function unitDirFor(ctx: NamespaceContext, id: string): string {
  return workdirPath(ctx.env, toolNamespace(ctx), id);
}

/** Unit id implied by the checked-out branch, or null. */
export function unitFromCwd(ctx: NamespaceContext & Pick<ToolContext, 'vault'>): string | null {
  const branch = currentBranch(ctx.cwd);
  if (!branch) return null;
  return unitFromBranch(branch, listUnitIds(ctx.vault, toolNamespace(ctx)));
}

/** Resolve `id` when given, else the branch-implied unit. */
export function resolveUnit(ctx: ToolContext, id?: string | null, opts: LoadOptions = {}): LoadedUnit | null {
  const resolved = id ?? unitFromCwd(ctx);
  return resolved ? loadUnit(ctx, resolved, opts) : null;
}

/** A history.note draft: one line of the unit's running history. */
export function note(text: string): EventDraft {
  return { type: 'history.note', data: { text } };
}

/** Pinned source text for a unit, or null when nothing was pinned. */
export function readSource(dir: string): string | null {
  const file = path.join(dir, 'source.md');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
}

/**
 * Write shared docs (name -> content) into a unit's working directory, then run
 * `fn` (which records events, capturing them). If `fn` throws, for example on a
 * screen refusal, the previous contents are put back so the refused text is not
 * captured by a later write.
 */
export function withDocs<T>(dir: string, docs: Record<string, string>, fn: () => T): T {
  const prev = Object.keys(docs).map((name) => {
    const file = path.join(dir, name);
    return { file, content: fs.existsSync(file) ? fs.readFileSync(file) : null };
  });
  for (const [name, content] of Object.entries(docs)) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  try {
    return fn();
  } catch (e) {
    for (const p of prev) {
      if (p.content === null) fs.rmSync(p.file, { force: true });
      else fs.writeFileSync(p.file, p.content);
    }
    throw e;
  }
}
