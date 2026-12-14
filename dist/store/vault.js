import fs from 'node:fs';
import path from 'node:path';
import { ensureStore } from './log.js';
import { unitDir } from './paths.js';
/** @deprecated removed in Task 8 */
export function ensureVault(root) {
    ensureStore(root);
}
export const UNIT_SUBDIRS = ['reviews', 'runs', 'drafts'];
/**
 * Create `units/<id>` with its reviews, runs and drafts subdirectories.
 * @deprecated removed in Task 8
 */
export function ensureUnitDir(vault, ns, id) {
    const dir = unitDir(vault, ns, id);
    for (const sub of UNIT_SUBDIRS)
        fs.mkdirSync(path.join(dir, sub), { recursive: true });
    return dir;
}
