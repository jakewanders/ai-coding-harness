import fs from 'node:fs';
import path from 'node:path';
import { predictFiles } from '../conductor/cluster.js';
import { readNamespaceEvents } from '../store/log.js';
import { replayUnit } from '../store/replay.js';
import { toolNamespace } from '../store/unit-store.js';
import { readSharedDoc } from '../store/workdir.js';
/**
 * Every unit in the namespace, replayed from the local clone of the team store, with the files each is expected
 * to touch (the `Files:` lines and backticked paths in its requirement and plan) and has touched (its commits).
 * Reads the store only: no network, no workdirs, nothing written. Units with no `unit.created` are left out.
 */
export function loadTeamView(ctx, opts = {}) {
    const ns = opts.ns ?? toolNamespace(ctx);
    const view = { units: new Map(), ns, files: new Map() };
    if (!fs.existsSync(path.join(ctx.vault, '.git')))
        return view;
    for (const [id, { events }] of readNamespaceEvents(ctx.vault, ns)) {
        const { state } = replayUnit(events);
        if (!state)
            continue;
        view.units.set(id, state);
        view.files.set(id, { predicted: predictedFiles(ctx.vault, state), committed: committedFiles(state) });
    }
    return view;
}
function predictedFiles(vault, state) {
    const docs = ['requirement.md', 'plan.md'].map((name) => readSharedDoc(vault, state, name) ?? '');
    return predictFiles(docs.join('\n'));
}
function committedFiles(state) {
    return [...new Set(state.commits.flatMap((c) => c.files ?? []))].sort();
}
