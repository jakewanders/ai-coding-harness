import { type LoadedConfig } from '../config/load.js';
import '../gates/index.js';
import type { SyncMode } from '../team/wiring.js';
import type { HookPayload } from './adapter.js';
export interface GuardDeps {
    env: NodeJS.ProcessEnv;
    now: () => Date;
    vault?: string;
    config?: LoadedConfig;
    /** How a heartbeat's commit syncs; `background` (a detached push) when absent. Tests use `off`. */
    syncMode?: SyncMode;
}
export type GuardOutcome = 'block' | 'warn' | 'pass' | 'silent';
export interface GuardReport {
    id: string;
    outcome: GuardOutcome;
    message?: string;
}
export interface PreBashResult {
    block: boolean;
    messages: string[];
    guards: GuardReport[];
    /** Why to ask the person before the command runs (§7.5), or null. A block wins over it. */
    ask: string | null;
}
export declare const OVERSIZE_BYTES: number;
/** Run every pre-bash guard in order; any block wins, warnings are collected. */
export declare function runPreBash(payload: HookPayload, deps: GuardDeps): Promise<PreBashResult>;
/** Edit, Write and MultiEdit (§7.5): ask when the edited file's unit is held by someone else now; heartbeat. */
export declare function runPreEdit(payload: HookPayload, deps: GuardDeps): Promise<{
    ask: string | null;
}>;
/** The harness unit tool (§7.5, R65): ask on a start, claim, advance or depend call carrying a token; heartbeat. */
export declare function runPreUnit(payload: HookPayload, deps: GuardDeps): Promise<{
    ask: string | null;
}>;
/** Stop hook: the one-line status of the unit implied by the branch, with its holder and unsynced events, or nothing. */
export declare function runStop(payload: HookPayload, deps: GuardDeps): Promise<{
    message: string;
}>;
