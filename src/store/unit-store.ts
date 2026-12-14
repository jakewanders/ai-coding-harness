import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { gitRoot, remoteUrl } from '../git/exec.js';
import type { ToolContext } from '../registry/tools.js';
import { resolveActor, type Actor } from '../team/identity.js';
import { EventSchema, newEventId, type EventData, type EventDraft, type HarnessEvent } from './events.js';
import { isSafeId, readLocal, workdirFor, workdirPath } from './local.js';
import { appendEvents, ensureStore, eventsDir, readEvents } from './log.js';
import { repoNamespace } from './paths.js';
import { replayUnit } from './replay.js';
import { ScreenError, dataItems, redactOutgoing, screenOutgoing, type ScreenItem } from './screen.js';
import type { UnitState } from './state.js';
import { captureDocs, markCaptured, materialize } from './workdir.js';

export { ScreenError, screenOutgoing };

export type UnitCreatedData = EventData<'unit.created'>;

/** What loadUnit could not apply or chose not to overwrite. */
export interface LoadNotes {
  /** Event files or events replay skipped, with the reason. */
  skipped: Array<{ ref: string; reason: string }>;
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
 * git). With `personalEmail` (team mode), a repo without a usable remote gets
 * `local/<sha256(email)[0..8]>/<dir>` so teammates' unrelated checkouts don't merge (§7.2).
 */
export function namespaceFor(cwd: string, opts: { personalEmail?: string } = {}): string {
  const root = gitRoot(cwd);
  const dir = path.basename(root ?? path.resolve(cwd));
  const ns = repoNamespace(root ? remoteUrl(root) : null, dir);
  if (!opts.personalEmail || ns !== `local/${dir}`) return ns;
  const hash = createHash('sha256').update(opts.personalEmail).digest('hex').slice(0, 8);
  return `local/${hash}/${dir}`;
}

/** The acting person: ctx.actor when set, else resolved from git config / HARNESS_IDENTITY. */
export function actorOf(ctx: ToolContext): Actor {
  return ctx.actor ?? resolveActor(ctx.cwd, ctx.env);
}

/** Ids of every unit under the namespace that has an events/ directory, sorted. */
export function listUnitIds(storeRoot: string, ns: string): string[] {
  const dir = path.join(storeRoot, ns, 'units');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && isSafeId(e.name) && fs.existsSync(path.join(dir, e.name, 'events')))
    .map((e) => e.name)
    .sort();
}

function hasStore(root: string): boolean {
  return fs.existsSync(path.join(root, '.git'));
}

function replayed(root: string, ns: string, id: string) {
  const { events, skipped: unreadable } = readEvents(root, eventsDir(root, ns, id));
  const { state, skipped } = replayUnit(events);
  return {
    events,
    state,
    skipped: [...unreadable.map((s) => ({ ref: s.file, reason: s.reason })), ...skipped.map((s) => ({ ref: s.id, reason: s.reason }))],
  };
}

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
export function loadUnit(ctx: Pick<ToolContext, 'vault' | 'cwd' | 'env'>, id: string, opts: LoadOptions = {}): LoadedUnit | null {
  if (!isSafeId(id) || !hasStore(ctx.vault)) return null;
  const ns = opts.ns ?? namespaceFor(ctx.cwd);
  const { events, state, skipped } = replayed(ctx.vault, ns, id);
  if (events.length === 0 || state === null) return null;
  const write = opts.materialize ?? true;
  const dir = write ? workdirFor(ctx.env, ns, id) : workdirPath(ctx.env, ns, id);
  const withLocal: UnitState = { ...state, worktree: readLocal(dir, ctx.env).worktree };
  const { rejected, keptLocal } = write ? materialize(ctx.vault, dir, withLocal) : { rejected: [], keptLocal: [] };
  const loaded: LoadedUnit = { id, dir, state: withLocal, ns };
  if (skipped.length || rejected.length || keptLocal.length) loaded.notes = { skipped, rejected, keptLocal };
  return loaded;
}

/** `count` distinct event ids that sort in creation order (shared timestamp, ascending suffix). */
function orderedIds(at: Date, actor: Actor, count: number, taken: (id: string) => boolean): string[] {
  for (let attempt = 0; attempt < 8; attempt++) {
    const start = randomBytes(2).readUInt16BE(0) % (0x10000 - count);
    const ids = Array.from({ length: count }, (_, i) =>
      newEventId(at, actor, () => (start + i).toString(16).padStart(4, '0')),
    );
    if (!ids.some(taken)) return ids;
  }
  throw new Error('could not allocate unique event ids');
}

interface PendingDoc { name: string; content: string }

/**
 * Build, validate, screen and commit events for one unit in a single commit.
 * Docs become doc.written events stored at `<ns>/units/<id>/docs/<name>/<event-id><ext>`.
 */
function commitUnit(
  ctx: ToolContext,
  ns: string,
  id: string,
  drafts: EventDraft[],
  docs: PendingDoc[],
  message?: string,
): boolean {
  if (drafts.length === 0 && docs.length === 0) return false;
  const actor = actorOf(ctx);
  const at = ctx.now();
  const dir = eventsDir(ctx.vault, ns, id);
  const ids = orderedIds(at, actor, drafts.length + docs.length, (eid) => fs.existsSync(path.join(dir, `${eid}.json`)));
  const unitRel = path.posix.join(ns, 'units', id);
  const docFiles = docs.map((d, i) => {
    const eid = ids[drafts.length + i]!;
    return { ...d, eid, rel: path.posix.join(unitRel, 'docs', d.name, `${eid}${path.posix.extname(d.name)}`) };
  });
  const allDrafts: EventDraft[] = [
    ...redactOutgoing(drafts),
    ...docFiles.map((d) => ({ type: 'doc.written' as const, data: { name: d.name, file: d.rel } })),
  ];
  const events: HarnessEvent[] = allDrafts.map((d, i) => ({
    schema: 1,
    id: ids[i]!,
    repo: ns,
    unit: d.ledger ? null : id,
    ...(d.ledger ? { ledger: d.ledger } : {}),
    type: d.type,
    at: at.toISOString(),
    actor,
    data: d.data,
  }));
  for (const ev of events) {
    const p = EventSchema.safeParse(ev);
    if (!p.success) throw new Error(`invalid ${ev.type} event: ${p.error.issues.map((i) => i.message).join('; ')}`);
  }
  const items: ScreenItem[] = [
    ...events.flatMap((ev) => dataItems(ev.type, ev.data)),
    ...docFiles.map((d) => ({ where: `doc ${d.name}`, text: d.content, kind: 'doc' as const })),
  ];
  const screen = screenOutgoing(items);
  if (!screen.ok) throw new ScreenError(screen.findings);
  appendEvents(ctx.vault, events, docFiles.map((d) => ({ rel: d.rel, content: d.content })), message);
  return true;
}

/**
 * Record events for a unit: capture changed shared docs from its working
 * directory, screen everything, append one commit, and return the reloaded
 * unit. Throws ScreenError (nothing written) on a screen hit; a commit failure
 * propagates and leaves the docs uncaptured.
 */
export function record(
  ctx: ToolContext,
  unit: { id: string; ns: string; dir: string },
  drafts: EventDraft[],
  opts: { message?: string } = {},
): LoadedUnit {
  const { state } = hasStore(ctx.vault) ? replayed(ctx.vault, unit.ns, unit.id) : { state: null };
  if (!state) throw new Error(`unit "${unit.id}" not found in ${unit.ns}`);
  const docs = captureDocs(ctx.vault, unit.dir, state);
  if (commitUnit(ctx, unit.ns, unit.id, drafts, docs, opts.message)) markCaptured(unit.dir, docs);
  const loaded = loadUnit(ctx, unit.id, { ns: unit.ns });
  if (!loaded) throw new Error(`unit "${unit.id}" could not be reloaded from ${unit.ns}`);
  return loaded;
}

/**
 * Create a unit: unit.created, then any `more` drafts (e.g. a history.note),
 * plus its pinned source.md when given, in one commit. Refuses an existing unit.
 */
export function createUnit(
  ctx: ToolContext,
  ns: string,
  id: string,
  created: UnitCreatedData,
  source: string | null,
  more: EventDraft[] = [],
): LoadedUnit {
  if (!isSafeId(id)) throw new Error(`invalid unit id ${JSON.stringify(id)}`);
  ensureStore(ctx.vault);
  if (readEvents(ctx.vault, eventsDir(ctx.vault, ns, id)).events.length > 0) {
    throw new Error(`unit "${id}" already exists in ${ns}`);
  }
  const docs = source === null ? [] : [{ name: 'source.md', content: source }];
  commitUnit(ctx, ns, id, [{ type: 'unit.created', data: created }, ...more], docs, `unit: create ${id}`);
  const loaded = loadUnit(ctx, id, { ns });
  if (!loaded) throw new Error(`unit "${id}" could not be loaded after creation in ${ns}`);
  return loaded;
}
