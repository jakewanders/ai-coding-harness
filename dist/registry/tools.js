import { z } from 'zod';
import { envelope, renderResponse } from '../contracts/envelope.js';
import { ScreenError } from '../store/screen.js';
import { ackToken, idText, shownWarnings } from '../team/check.js';
import { ClaimRequiredError } from '../team/decide.js';
/** Identity with a type check; keeps tool files declarative. */
export function defineTool(def) {
    return def;
}
/** Typed helper so action handlers infer their input type from the schema. */
export function action(def) {
    return def;
}
/** Build a ToolResult: prose plus the rendered envelope. */
export function result(text, env) {
    return { text: renderResponse(text, env), envelope: env };
}
export function fail(summary, data = null) {
    return result(summary, envelope(false, summary, data));
}
/** The lines that put warnings in front of the user. */
export function askUserLines(warnings) {
    return ['Ask the user before continuing:', ...warnings.map((w) => `- ${w.message}`)];
}
class UnrecordedError extends Error {
    reason;
    effect;
    constructor(reason, effect) {
        super(reason instanceof Error ? reason.message : String(reason));
        this.reason = reason;
        this.effect = effect;
        this.name = 'UnrecordedError';
    }
}
/**
 * Record work that has already had its side effect. When `write` fails, dispatch answers as it would for that
 * failure, and also says what happened, that it was not recorded, and what a repeat of the call would do.
 */
export function recordAfter(effect, write) {
    try {
        return write();
    }
    catch (e) {
        throw new UnrecordedError(e, effect);
    }
}
const notRecorded = (effect) => [`${effect.happened}\n\nThat was not recorded.`, ''];
/**
 * The one response for a refused claim, wherever it happened: `needs_confirmation` with the warnings and their
 * token, or `claim_required` when the unit is free and only has to be claimed. After a side effect it says what
 * happened instead of telling the caller to repeat the call.
 */
export function claimRefused(e, tool, actionName, effect) {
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
export function describeTool(t) {
    return `${t.description.trim()} Actions: ${Object.keys(t.actions).join(', ')}.`;
}
/**
 * One JSON schema per tool for the MCP host: `action` is a required enum and
 * every parameter of every action is merged in as optional.
 */
export function toolInputSchema(t) {
    const properties = {
        action: { type: 'string', enum: Object.keys(t.actions), description: 'Which action to perform.' },
    };
    for (const [name, def] of Object.entries(t.actions)) {
        const json = z.toJSONSchema(def.schema, { io: 'input', unrepresentable: 'any' });
        for (const [prop, schema] of Object.entries(json.properties ?? {})) {
            if (prop === 'action')
                continue;
            const existing = properties[prop];
            const described = { ...schema };
            const desc = described.description ?? '';
            const tagged = `[${name}] ${desc}`.trim();
            described.description = existing?.description ? `${existing.description}; ${tagged}` : tagged;
            properties[prop] = described;
        }
    }
    return { type: 'object', properties, required: ['action'], additionalProperties: true };
}
function issuePaths(err) {
    return err.issues.map((i) => `${i.path.length ? i.path.join('.') : '(root)'}: ${i.message}`).join('; ');
}
/** Validate the action name, then its params, then run the handler. Never throws. */
export async function dispatch(t, input, ctx) {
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
    }
    catch (thrown) {
        const effect = thrown instanceof UnrecordedError ? thrown.effect : undefined;
        const e = thrown instanceof UnrecordedError ? thrown.reason : thrown;
        if (e instanceof ClaimRequiredError)
            return claimRefused(e, t.name, name, effect);
        const screened = e instanceof ScreenError;
        const message = e instanceof Error ? e.message : String(e);
        const summary = screened ? `${t.name} ${name}: ${message}` : `${t.name} ${name} failed: ${message}`;
        const data = screened ? { screen: e.findings } : null;
        if (!effect)
            return fail(summary, data);
        const text = [...notRecorded(effect), summary, '', effect.retry].join('\n');
        return result(text, envelope(false, summary, { ...data, unrecorded: effect.data ?? {} }));
    }
}
