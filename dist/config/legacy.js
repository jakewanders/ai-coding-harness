/**
 * Deprecated config spellings, upgraded in memory before validation so that
 * older files keep loading. Each upgrade yields a note that `system doctor`
 * prints; the file on disk is never rewritten.
 */
function isPlainObject(v) {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}
/**
 * Top-level keys that were removed rather than renamed. A layer carrying one
 * is a config error with this pointer, not a silent upgrade.
 */
export const REMOVED_KEYS = {
    store: '"store" was replaced by "team" (see README "Team setup")',
};
/** Stage ids renamed in the stage-vocabulary change. */
export const LEGACY_STAGE_IDS = { scope: 'define', verify: 'walkthrough', publish: 'pr', close: 'wrap_up' };
function renameKeys(obj, map, where, notes) {
    const out = {};
    for (const [key, value] of Object.entries(obj)) {
        const now = map[key];
        if (now && !(now in obj)) {
            out[now] = value;
            notes.push(`${where}: "${key}" is deprecated, use "${now}"`);
        }
        else if (now) {
            notes.push(`${where}: ignoring deprecated "${key}" because "${now}" is also set`);
        }
        else {
            out[key] = value;
        }
    }
    return out;
}
/** Return the config with deprecated keys and stage ids rewritten, plus a note per rewrite. */
export function upgradeLegacyConfig(raw) {
    const notes = [];
    const out = { ...raw };
    if ('seats' in out) {
        if ('roles' in out) {
            notes.push('"seats" is deprecated; ignoring it because "roles" is also set');
        }
        else {
            out.roles = out.seats;
            notes.push('"seats" is deprecated, use "roles"');
        }
        delete out.seats;
    }
    if (isPlainObject(out.gates)) {
        const gates = {};
        for (const [id, override] of Object.entries(out.gates)) {
            if (isPlainObject(override) && typeof override.requires === 'string' && override.requires.startsWith('seat:')) {
                notes.push(`gates.${id}.requires: "${override.requires}" is deprecated, use "role:${override.requires.slice('seat:'.length)}"`);
                gates[id] = { ...override, requires: `role:${override.requires.slice('seat:'.length)}` };
            }
            else {
                gates[id] = override;
            }
        }
        out.gates = gates;
    }
    if (Array.isArray(out.tickets)) {
        out.tickets = out.tickets.map((rule, i) => {
            if (!isPlainObject(rule) || !isPlainObject(rule.status_hints))
                return rule;
            return { ...rule, status_hints: renameKeys(rule.status_hints, LEGACY_STAGE_IDS, `tickets[${i}].status_hints`, notes) };
        });
    }
    if (Array.isArray(out.custom_gates)) {
        out.custom_gates = out.custom_gates.map((gate, i) => {
            if (!isPlainObject(gate) || typeof gate.stage !== 'string' || !(gate.stage in LEGACY_STAGE_IDS))
                return gate;
            notes.push(`custom_gates[${i}].stage: "${gate.stage}" is deprecated, use "${LEGACY_STAGE_IDS[gate.stage]}"`);
            return { ...gate, stage: LEGACY_STAGE_IDS[gate.stage] };
        });
    }
    if (isPlainObject(out.modes)) {
        const modes = {};
        for (const [name, mode] of Object.entries(out.modes)) {
            modes[name] = isPlainObject(mode) ? renameKeys(mode, { verify_after_publish: 'walkthrough_after_pr' }, `modes.${name}`, notes) : mode;
        }
        out.modes = modes;
    }
    return { raw: out, notes };
}
