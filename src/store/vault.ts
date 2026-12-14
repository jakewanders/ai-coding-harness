import fs from 'node:fs';
import path from 'node:path';
import { ensureStore } from './log.js';
import { unitDir } from './paths.js';

/** @deprecated removed in Task 8 */
export function ensureVault(root: string): void {
  ensureStore(root);
}

export const UNIT_SUBDIRS = ['reviews', 'runs', 'drafts'] as const;

/**
 * Create `units/<id>` with its reviews, runs and drafts subdirectories.
 * @deprecated removed in Task 8
 */
export function ensureUnitDir(vault: string, ns: string, id: string): string {
  const dir = unitDir(vault, ns, id);
  for (const sub of UNIT_SUBDIRS) fs.mkdirSync(path.join(dir, sub), { recursive: true });
  return dir;
}
