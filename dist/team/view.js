import fs from 'node:fs';
import path from 'node:path';
import { predictFiles } from '../conductor/cluster.js';
import { isSafeId } from '../store/local.js';
import { readNamespaceEvents } from '../store/log.js';
import { replayUnit } from '../store/replay.js';
import { toolNamespace } from '../store/namespace.js';
import { readSharedDoc } from '../store/workdir.js';
/**
 * Every unit in the namespace, replayed from the local clone of the team store, with the files each is expected
 * to touch (the `Files:` lines and backticked paths in its requirement and plan) and has touched (its commits).
 * Reads the store only: no network, no workdirs, nothing written. One unit's bad history stops at that unit: a bad
 * id is left out, and a unit nothing can be replayed for is `unreadable`. `files: false` leaves the file lists empty.
 */
export function loadTeamView(ctx, opts = {}) {
    const ns = opts.ns ?? toolNamespace(ctx);
    const unreadable = new Set();
    const view = { units: new Map(), ns, files: new Map(), unreadable };
    if (!fs.existsSync(path.join(ctx.vault, '.git')))
        return view;
    for (const [id, { events }] of readNamespaceEvents(ctx.vault, ns)) {
        if (!isSafeId(id))
            continue;
        try {
            const { state } = replayUnit(events, { repo: ns, unit: id });
            if (!state) {
                unreadable.add(id);
                continue;
            }
            view.units.set(id, state);
            if (opts.files !== false)
                view.files.set(id, { predicted: predictedFiles(ctx.vault, state), committed: committedFiles(state) });
        }
        catch {
            if (!view.units.has(id))
                unreadable.add(id); // only the file prediction failed when it is in units
        }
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
