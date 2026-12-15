import { localRoot } from './paths.js';
export { localRoot };
/** Longest unit or ledger id, so an instruction can always carry the whole id. */
export declare const MAX_ID = 100;
/** Control, format, line and paragraph separator characters, and lone surrogates. */
export declare const UNSAFE_CHARS: RegExp;
/** The id rule, for a refusal. */
export declare const ID_RULE = "an id starts with a letter or digit, has only letters, digits, dots, underscores and hyphens (ASCII), and at most 100 characters";
/**
 * A unit or ledger id (R46): ASCII, so it is the same bytes on every filesystem and valid in a doc path, an
 * instruction and a pathspec. Namespace segments are not ids; see isSafeNamespace.
 */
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
