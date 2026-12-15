import { z } from 'zod';
import type { LoadedConfig } from '../config/load.js';
import { envelope, renderResponse, type Envelope } from '../contracts/envelope.js';
import { ScreenError } from '../store/screen.js';
import { ackToken, idText, shownWarnings, type StartWarning } from '../team/check.js';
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
export function defineTool(def: ToolDef): ToolDef {
  return def;
}

/** Typed helper so action handlers infer their input type from the schema. */
export function action<S extends z.ZodTypeAny>(def: ActionDef<S>): ActionDef {
  return def as unknown as ActionDef;
}

/** Build a ToolResult: prose plus the rendered envelope. */
export function result(text: string, env: Envelope): ToolResult {
  return { text: renderResponse(text, env), envelope: env };
}

export function fail(summary: string, data: unknown = null): ToolResult {
  return result(summary, envelope(false, summary, data));
}

/** The lines that put warnings in front of the user. */
export function askUserLines(warnings: StartWarning[]): string[] {
  return ['Ask the user before continuing:', ...warnings.map((w) => `- ${w.message}`)];
}

/** What a tool had already done when its record failed (R38). */
export interface SideEffect {
  /** What happened, for the reader. */
  happened: string;
  /** What repeating the call does now. Replaces "repeat the original call". */
  retry: string;
  /** Returned as `data.unrecorded`. */
  data?: Record<string, unknown>;
}

class UnrecordedError extends Error {
  constructor(
    readonly reason: unknown,
    readonly effect: SideEffect,
  ) {
    super(reason instanceof Error ? reason.message : String(reason));
    this.name = 'UnrecordedError';
  }
}

/**
 * Record work that has already had its side effect. When `write` fails, dispatch answers as it would for that
 * failure, and also says what happened, that it was not recorded, and what a repeat of the call would do.
 */
export function recordAfter<T>(effect: SideEffect, write: () => T): T {
  try {
    return write();
  } catch (e) {
    throw new UnrecordedError(e, effect);
  }
}

const notRecorded = (effect: SideEffect): string[] => [`${effect.happened}\n\nThat was not recorded.`, ''];

/**
 * The one response for a refused claim, wherever it happened: `needs_confirmation` with the warnings and their
 * token, or `claim_required` when the unit is free and only has to be claimed. After a side effect it says what
 * happened instead of telling the caller to repeat the call.
 */
export function claimRefused(e: ClaimRequiredError, tool: string, actionName: string, effect?: SideEffect): ToolResult {
  const unit = idText(e.id);
  const call = `${tool} ${actionName}`;
  const before = effect ? notRecorded(effect) : [];
  const unrecorded = effect ? { unrecorded: effect.data ?? {} } : {};
  const andRepeat = effect ? `. ${effect.retry}` : `, then repeat the original call (${call}).`;
  const whyRepeat = effect ? `. ${effect.retry}` : `, then repeat ${call}`;
  if (e.warnings.length === 0) {
    const text = [...before, `${unit} is not claimed. Call \`unit claim\` with id ${unit}${andRepeat}`].join('\n');
    const next = [{ tool: 'unit', action: 'claim', why: `claim ${unit}${whyRepeat}` }];
    return result(text, envelope(false, 'claim_required', { id: e.id, warnings: [], ...unrecorded }, next));
  }
  const acknowledge = ackToken(e.id, e.actor, e.warnings);
  const viaClaim = e.confirmBy === 'claim';
  const goAhead = viaClaim
    ? `call \`unit claim\` with id ${unit} and acknowledge "${acknowledge}"${andRepeat}`
    : `repeat ${call} with acknowledge "${acknowledge}".`;
  const text = [...before, ...askUserLines(e.warnings), '', `Only if the user says to go ahead, ${goAhead}`].join('\n');
  const next = viaClaim
    ? { tool: 'unit', action: 'claim', why: `ask the user first; if they agree, claim ${unit} with acknowledge "${acknowledge}"${whyRepeat}` }
    : { tool, action: actionName, why: `ask the user first; if they agree, repeat ${call} with acknowledge "${acknowledge}"` };
  return result(text, envelope(false, 'needs_confirmation', { id: e.id, warnings: shownWarnings(e.warnings), acknowledge, ...unrecorded }, [next]));
}

/** `<description> Actions: a, b, c.` with the action list computed from the registry. */
export function describeTool(t: ToolDef): string {
  return `${t.description.trim()} Actions: ${Object.keys(t.actions).join(', ')}.`;
}

type JsonSchema = Record<string, unknown> & { properties?: Record<string, unknown>; required?: string[] };

/**
 * One JSON schema per tool for the MCP host: `action` is a required enum and
 * every parameter of every action is merged in as optional.
 */
export function toolInputSchema(t: ToolDef): JsonSchema {
  const properties: Record<string, unknown> = {
    action: { type: 'string', enum: Object.keys(t.actions), description: 'Which action to perform.' },
  };
  for (const [name, def] of Object.entries(t.actions)) {
    const json = z.toJSONSchema(def.schema, { io: 'input', unrepresentable: 'any' }) as JsonSchema;
    for (const [prop, schema] of Object.entries(json.properties ?? {})) {
      if (prop === 'action') continue;
      const existing = properties[prop] as { description?: string } | undefined;
      const described = { ...(schema as Record<string, unknown>) };
      const desc = (described.description as string | undefined) ?? '';
      const tagged = `[${name}] ${desc}`.trim();
      described.description = existing?.description ? `${existing.description}; ${tagged}` : tagged;
      properties[prop] = described;
    }
  }
  return { type: 'object', properties, required: ['action'], additionalProperties: true };
}

function issuePaths(err: z.ZodError): string {
  return err.issues.map((i) => `${i.path.length ? i.path.join('.') : '(root)'}: ${i.message}`).join('; ');
}

/** Validate the action name, then its params, then run the handler. Never throws. */
export async function dispatch(t: ToolDef, input: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const valid = Object.keys(t.actions);
  const name = typeof input.action === 'string' ? input.action : '';
  const def = t.actions[name];
  if (!def) {
    const shown = name ? `unknown action "${name}"` : 'missing action';
    return fail(`${t.name}: ${shown}; valid actions: ${valid.join(', ')}`, { valid_actions: valid });
  }
  const { action: _drop, ...params } = input;
  const parsed = def.schema.safeParse(params);
  if (!parsed.success) {
    return fail(`${t.name} ${name}: invalid params: ${issuePaths(parsed.error)}`, { issues: parsed.error.issues });
  }
  try {
    return await def.handler(parsed.data, ctx);
  } catch (thrown) {
    const effect = thrown instanceof UnrecordedError ? thrown.effect : undefined;
    const e = thrown instanceof UnrecordedError ? thrown.reason : thrown;
    if (e instanceof ClaimRequiredError) return claimRefused(e, t.name, name, effect);
    const screened = e instanceof ScreenError;
    const message = e instanceof Error ? e.message : String(e);
    const summary = screened ? `${t.name} ${name}: ${message}` : `${t.name} ${name} failed: ${message}`;
    const data = screened ? { screen: e.findings } : null;
    if (!effect) return fail(summary, data);
    const text = [...notRecorded(effect), summary, '', effect.retry].join('\n');
    return result(text, envelope(false, summary, { ...data, unrecorded: effect.data ?? {} }));
  }
}
