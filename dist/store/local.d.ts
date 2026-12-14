import { localRoot } from './paths.js';
export { localRoot };
/** Local working directory for a unit; creates reviews/, runs/ and drafts/. */
export declare function workdirFor(env: NodeJS.ProcessEnv, ns: string, id: string): string;
export interface LocalData {
    worktree: string | null;
}
/** Read local.json (worktree expanded to an absolute path). Missing file reads as null. */
export declare function readLocal(dir: string, env?: NodeJS.ProcessEnv): LocalData;
/** Write local.json with the worktree stored home-relative. */
export declare function writeLocal(dir: string, data: LocalData, env?: NodeJS.ProcessEnv): void;
