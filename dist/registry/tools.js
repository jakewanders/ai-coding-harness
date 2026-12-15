import { z } from 'zod';
import { envelope, renderResponse } from '../contracts/envelope.js';
import { ScreenError } from '../store/screen.js';
import { ackToken, safeText } from '../team/check.js';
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
/**
 * The one response for a refused claim, wherever it happened: `needs_confirmation` with the warnings and their
 * token, or `claim_required` when the unit is free and only has to be claimed.
 */
export function claimRefused(e, tool, actionName) {
    const unit = safeText(e.id);
    const call = `${tool} ${actionName}`;
    if (e.warnings.length === 0) {
        const text = `${unit} is not claimed. Call \`unit claim\` with id ${unit}, then repeat the original call (${call}).`;
        const next = [{ tool: 'unit', action: 'claim', why: `claim ${unit}, then repeat ${call}` }];
        return result(text, envelope(false, 'claim_required', { id: e.id, warnings: [] }, next));
    }
    const acknowledge = ackToken(e.id, e.warnings);
    const viaClaim = e.confirmBy === 'claim';
    const goAhead = viaClaim
        ? `call \`unit claim\` with id ${unit} and acknowledge "${acknowledge}", then repeat the original call (${call})`
        : `repeat ${call} with acknowledge "${acknowledge}"`;
    const text = [...askUserLines(e.warnings), '', `Only if the user says to go ahead, ${goAhead}.`].join('\n');
    const next = viaClaim
        ? { tool: 'unit', action: 'claim', why: `ask the user first; if they agree, claim ${unit} with acknowledge "${acknowledge}", then repeat ${call}` }
        : { tool, action: actionName, why: `ask the user first; if they agree, repeat ${call} with acknowledge "${acknowledge}"` };
    return result(text, envelope(false, 'needs_confirmation', { id: e.id, warnings: e.warnings, acknowledge }, [next]));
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
    catch (e) {
        if (e instanceof ClaimRequiredError)
            return claimRefused(e, t.name, name);
        if (e instanceof ScreenError)
            return fail(`${t.name} ${name}: ${e.message}`, { screen: e.findings });
        const message = e instanceof Error ? e.message : String(e);
        return fail(`${t.name} ${name} failed: ${message}`);
    }
}
