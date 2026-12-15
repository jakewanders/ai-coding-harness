import { type ToolContext } from '../registry/tools.js';
import { type LoadedUnit } from '../store/units.js';
export declare const DEFAULT_TIMEOUT_MS: number;
export declare const SUMMARY_LINES = 20;
/** Longest run summary stored in the team store (its last characters); the full log stays local. */
export declare const STORED_SUMMARY_CHARS = 300;
export interface ProfileCommands {
    commands: Record<string, string>;
    inferred: boolean;
    evidence: Record<string, string>;
}
/** Configured commands for the unit's repo, else inferred ones flagged as such. */
export declare function profileCommands(ctx: ToolContext, unit: LoadedUnit): ProfileCommands;
export declare const execTool: import("../registry/tools.js").ToolDef;
