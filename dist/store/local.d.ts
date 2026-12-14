import { localRoot } from './paths.js';
export { localRoot };
/** A unit or ledger id usable as one path segment: non-empty, not `.`/`..`, no slash, backslash or NUL. */
export declare function isSafeId(id: string): boolean;
/** A repo namespace usable as a relative path: non-empty `/`-separated segments, none `.`/`..`, no backslash or NUL. */
export declare function isSafeNamespace(ns: string): boolean;
/** Path of a unit's local working directory, validated but not created. */
export declare function workdirPath(env: NodeJS.ProcessEnv, ns: string, id: string): string;
/** Local working directory for a unit; creates reviews/, runs/ and drafts/. */
export declare function workdirFor(env: NodeJS.ProcessEnv, ns: string, id: string): string;
export interface LocalData {
    worktree: string | null;
}
/** Read local.json (worktree expanded to an absolute path). Missing file reads as null. */
export declare function readLocal(dir: string, env?: NodeJS.ProcessEnv): LocalData;
/** Write local.json with the worktree stored home-relative. */
export declare function writeLocal(dir: string, data: LocalData, env?: NodeJS.ProcessEnv): void;
