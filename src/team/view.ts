import fs from 'node:fs';
import path from 'node:path';
import { predictFiles } from '../conductor/cluster.js';
import type { ToolContext } from '../registry/tools.js';
import { readNamespaceEvents } from '../store/log.js';
import { replayUnit } from '../store/replay.js';
import type { UnitState } from '../store/state.js';
import { toolNamespace, type NamespaceContext } from '../store/unit-store.js';
import { readSharedDoc } from '../store/workdir.js';
import type { TeamView } from './check.js';

/**
 * Every unit in the namespace, replayed from the local clone of the team store, with the files each is expected
 * to touch (the `Files:` lines and backticked paths in its requirement and plan) and has touched (its commits).
 * Reads the store only: no network, no workdirs, nothing written. Units with no `unit.created` are left out.
 */
export function loadTeamView(ctx: NamespaceContext & Pick<ToolContext, 'vault'>, opts: { ns?: string } = {}): TeamView {
  const ns = opts.ns ?? toolNamespace(ctx);
  const view: TeamView = { units: new Map(), ns, files: new Map() };
  if (!fs.existsSync(path.join(ctx.vault, '.git'))) return view;
  for (const [id, { events }] of readNamespaceEvents(ctx.vault, ns)) {
    const { state } = replayUnit(events);
    if (!state) continue;
    view.units.set(id, state);
    view.files.set(id, { predicted: predictedFiles(ctx.vault, state), committed: committedFiles(state) });
  }
  return view;
}

function predictedFiles(vault: string, state: UnitState): string[] {
  const docs = ['requirement.md', 'plan.md'].map((name) => readSharedDoc(vault, state, name) ?? '');
  return predictFiles(docs.join('\n'));
}

function committedFiles(state: UnitState): string[] {
  return [...new Set(state.commits.flatMap((c) => c.files ?? []))].sort();
}
