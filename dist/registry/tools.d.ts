import { z } from 'zod';
import type { LoadedConfig } from '../config/load.js';
import { type Envelope } from '../contracts/envelope.js';
import { type StartWarning } from '../team/check.js';
import { ClaimRequiredError } from '../team/decide.js';
import type { Actor } from '../team/identity.js';
import type { SyncMode } from '../team/wiring.js';
export interface ToolContext {
    cwd: string;
    env: NodeJS.ProcessEnv;
    config: LoadedConfig;
    vault: string;
    root: string;
    now: () => Date;
    /** Who is acting; resolved from git config / HARNESS_IDENTITY when absent. */
    actor?: Actor;
    /** How writes sync with the team remote; `background` when absent. Tests use `inline`. */
    syncMode?: SyncMode;
    /** How long a claim's push waits for one already running on this machine; tests shorten it. */
    syncLockWaitMs?: number;
}
export interface ToolResult {
    text: string;
    envelope: Envelope;
}
export interface ActionDef<S extends z.ZodTypeAny = z.ZodTypeAny> {
    describe: string;
    schema: S;
    handler: (input: z.infer<S>, ctx: ToolContext) => Promise<ToolResult>;
}
export interface ToolDef {
    name: string;
    description: string;
    actions: Record<string, ActionDef>;
}
/** Identity with a type check; keeps tool files declarative. */
export declare function defineTool(def: ToolDef): ToolDef;
/** Typed helper so action handlers infer their input type from the schema. */
export declare function action<S extends z.ZodTypeAny>(def: ActionDef<S>): ActionDef;
/** Build a ToolResult: prose plus the rendered envelope. */
export declare function result(text: string, env: Envelope): ToolResult;
export declare function fail(summary: string, data?: unknown): ToolResult;
/** The lines that put warnings in front of the user. */
export declare function askUserLines(warnings: StartWarning[]): string[];
/** What a tool had already done when its record failed (R38). */
export interface SideEffect {
    /** What happened, for the reader. */
    happened: string;
    /** What repeating the call does now. Replaces "repeat the original call". */
    retry: string;
    /** Returned as `data.unrecorded`. */
    data?: Record<string, unknown>;
}
/**
 * Record work that has already had its side effect. When `write` fails, dispatch answers as it would for that
 * failure, and also says what happened, that it was not recorded, and what a repeat of the call would do.
 */
export declare function recordAfter<T>(effect: SideEffect, write: () => T): T;
/**
 * The one response for a refused claim, wherever it happened: `needs_confirmation` with the warnings and their
 * token, or `claim_required` when the unit is free and only has to be claimed. After a side effect it says what
 * happened instead of telling the caller to repeat the call.
 */
export declare function claimRefused(e: ClaimRequiredError, tool: string, actionName: string, effect?: SideEffect): ToolResult;
/** `<description> Actions: a, b, c.` with the action list computed from the registry. */
export declare function describeTool(t: ToolDef): string;
type JsonSchema = Record<string, unknown> & {
    properties?: Record<string, unknown>;
    required?: string[];
};
/**
 * One JSON schema per tool for the MCP host: `action` is a required enum and
 * every parameter of every action is merged in as optional.
 */
export declare function toolInputSchema(t: ToolDef): JsonSchema;
/** Validate the action name, then its params, then run the handler. Never throws. */
export declare function dispatch(t: ToolDef, input: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>;
export {};
