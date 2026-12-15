import fs from 'node:fs';
import { z } from 'zod';
import { buildHeader, renderBrief } from '../brief/render.js';
import '../flows/index.js';
import '../gates/index.js';
import { envelope } from '../contracts/envelope.js';
import { defaultBranch } from '../git/exec.js';
import { BUILT_IN_MODES, resolveMode, UnknownModeError } from '../modes.js';
import { REPORT_FLOWS, openQuestions } from '../conductor/questions.js';
import { routeNext } from '../conductor/route.js';
import { hasCapability, resolveGates, transitionAllowed } from '../registry/gates.js';
import { CORE_ORDER, isCoreStage, nextStageFor, stageEntry } from '../registry/stages.js';
import { action, askUserLines, defineTool, fail, result } from '../registry/tools.js';
import { selectDocs } from '../kits/select.js';
import { startUnitId } from '../store/ids.js';
import { foreignPullRepo } from '../store/pull-repo.js';
import { ID_RULE, MAX_ID, isSafeId } from '../store/local.js';
import { own } from '../store/own.js';
import { SOURCE_KINDS } from '../store/state.js';
import { applyTransition } from '../store/transition.js';
import { actorOf, canWrite, claimUnit, listUnitIds, loadUnit, note, record, refreshIfTentative, requireClaim, resolveUnit, toolNamespace, unreadableUnit, } from '../store/units.js';
import { readSharedDoc } from '../store/workdir.js';
import { MAX_LISTED, ackToken, addedDependencies, asksUser, checkStart, holderLabel, holderName, idText, list, safeText, sharedNames, shownWarnings, unfinishedDependencies, } from '../team/check.js';
import { isDone, staleMinutesOf } from '../team/claims.js';
import { ClaimRequiredError, decideClaim } from '../team/decide.js';
import { loadTeamView } from '../team/view.js';
import { fetchBefore, tentativeLines } from '../team/wiring.js';
import { questionText, shownFields } from '../text/safe.js';
const MAX_DEPENDS = 50;
function statusLine(s) {
    const { mode, branch } = shownFields(s);
    return `${s.id} · ${s.stage} · cycle ${s.cycle} · ${mode} · ${branch ?? 'no branch'}`;
}
/** The holder part of a status or list line (Run 6: same-name teammates are told apart by holderLabel). */
function heldBy(holder) {
    return holder === null ? 'unclaimed' : `held by ${holder}`;
}
function briefNext(id, why) {
    return [{ tool: 'unit', action: 'brief', why: `${why}; request the brief for ${id}` }];
}
function modeOf(state, ctx) {
    try {
        return resolveMode(state.mode, ctx.config.config);
    }
    catch (e) {
        if (e instanceof UnknownModeError)
            return resolveMode('thorough', ctx.config.config);
        throw e;
    }
}
/**
 * Gates that apply to a move `from` -> `to`: the exit gates of `from`, plus the
 * gates registered on the terminal stage when entering it. wrap_up can never be
 * left, so its gates (pr_recorded) are entry gates.
 */
async function gatesForMove(from, to, unit, ctx, mode) {
    const exit = await gatesFor(from, unit, ctx, mode);
    const terminal = CORE_ORDER[CORE_ORDER.length - 1];
    return to === terminal && from !== terminal ? [...exit, ...(await gatesFor(terminal, unit, ctx, mode))] : exit;
}
async function gatesFor(stage, unit, ctx, mode) {
    return resolveGates(stage, { state: unit.state, config: ctx.config.config, unitDir: unit.dir, worktree: unit.state.worktree, cwd: ctx.cwd, vault: ctx.vault, readDoc: (name) => readSharedDoc(ctx.vault, unit.state, name) }, mode);
}
function routing(state, ctx, mode) {
    return { skip: mode.skip_stages, browserUi: hasCapability(ctx.config.config, state.repo, 'browser_ui') };
}
function notFound(id, ctx) {
    if (isSafeId(id) && loadTeamView(ctx).unreadable?.has(id))
        return fail(unreadableUnit(id).message);
    const known = listUnitIds(ctx.vault, toolNamespace(ctx));
    const more = known.length > MAX_LISTED ? ` and ${known.length - MAX_LISTED} more` : '';
    const listed = known.length ? `; known: ${known.slice(0, MAX_LISTED).map(idText).join(', ')}${more}` : '';
    return fail(`unit "${safeText(id, MAX_ID)}" not found in ${toolNamespace(ctx)}${listed}`);
}
function invalidIds(actionName, ids) {
    const shown = list(ids.map((id) => `"${safeText(id)}"`));
    const explicit = actionName === 'start' ? '. Start again with an explicit id, such as "ABC-123"' : '';
    return fail(`unit ${actionName}: invalid unit id ${shown}; ${ID_RULE}${explicit}`);
}
function pinnedText(source, text, ref) {
    if (source === 'file' && ref && !text?.trim())
        return fs.readFileSync(ref, 'utf8');
    return text ?? null;
}
/**
 * The cycle a late build report belongs to, or null (R61). `vcs commit` moves a unit from build to review, so the
 * build stage's closing report arrives at review. It lands when this review was entered after a commit of this
 * build (made since the previous review ended) and nothing has reported for review yet. It is stored on the cycle
 * the build ran in and marked `late`, so routing never reads it: not at review, and not at a retry build that runs
 * on the same cycle.
 */
function lateBuildCycle(state) {
    if (state.stage !== 'review')
        return null;
    if ((state.reports?.review ?? []).some((r) => r.cycle === state.cycle))
        return null;
    const reviews = state.timers.filter((t) => t.stage === 'review');
    // Entering review again raised the cycle, so the build before it ran one cycle lower.
    const built = reviews.length > 1 ? state.cycle - 1 : state.cycle;
    const since = reviews.at(-2)?.ended_at ?? null;
    return state.commits.some((c) => c.cycle === built && (since === null || c.at >= since)) ? built : null;
}
/** Start will not make an existing unit stand for other work (R40). Nothing is claimed or written. */
class StartRefusedError extends Error {
}
function refuseStart(id, why) {
    const unit = idText(id);
    const summary = `unit start: ${unit} ${why}, so nothing was claimed or changed`;
    const text = `${summary}. To work on that unit, call \`unit claim\` with id ${unit}. For new work, start again with an explicit id.`;
    const next = [{ tool: 'unit', action: 'claim', why: `claim ${unit} to work on that unit, or start again with an explicit id for new work` }];
    return result(text, envelope(false, summary, { id, existing: true }, next));
}
/** What a claim response says about its push: tentative until the remote has it (§7.4). */
function syncData(sync) {
    return { tentative: sync.tentative, sync: sync.state };
}
/** Warnings that only inform (R63), as lines under a success; none when there are none. */
function infoLines(info) {
    return info.length ? ['', 'For information:', ...info.map((w) => `- ${w.message}`)] : [];
}
const acknowledgeParam = z.string().optional().describe('Token from needs_confirmation; pass it only after the user said to go ahead.');
const OUTCOME_WORDS = {
    created: 'created and claimed',
    claimed: 'claimed',
    resumed: 'claim resumed by this session',
    held: 'already held by this agent',
};
/** Why this actor cannot release the unit. */
function releaseRefused(unit, ctx) {
    const { claim } = unit.state;
    const id = idText(unit.id);
    if (!claim)
        return fail(`unit release: ${id} is not claimed`);
    const holder = claim.email === actorOf(ctx).email ? 'another of your sessions' : holderName(claim);
    return fail(`unit release: ${id} is held by ${holder}; only the holder can release it`);
}
export const unitTool = defineTool({
    name: 'unit',
    description: 'Unit of work bookkeeping: start, claim, status, list, brief, advance, report and route through the core stages.',
    actions: {
        start: action({
            describe: 'Create a unit from a source (ticket, pr, url, file, conversation, text), pin its text and claim it; an existing id is a claim attempt, refused when the unit is finished or a derived id has a different source. Asks first when the pre-start check warns.',
            schema: z.object({
                source: z.enum(SOURCE_KINDS).describe('Where the unit comes from.'),
                ref: z.string().optional().describe('Ticket key, PR reference, url, or file path.'),
                id: z.string().optional().describe('Unit id; defaults to the ticket key or a synthetic local id.'),
                mode: z.string().optional().describe('Run mode name; defaults to thorough.'),
                text: z.string().optional().describe('Verbatim source text to pin.'),
                acknowledge: acknowledgeParam,
            }),
            handler: async (input, ctx) => {
                const ns = toolNamespace(ctx);
                // A derived id would name this repo's pull of that number (closing review m8); an explicit id names none (R74).
                const foreign = input.source === 'pr' && input.ref && input.id === undefined ? foreignPullRepo(input.ref, ns) : null;
                if (foreign) {
                    return fail(`unit start: ${safeText(input.ref.trim(), 200)} is a pull request of ${foreign}, not of ${ns}; start it from a checkout of ${foreign}, or pass an explicit id to track it here`);
                }
                const id = startUnitId(input);
                if (input.source === 'file' && !input.ref && input.text === undefined)
                    return fail('unit start: file sources need a ref (the path) or text');
                if (id === null) {
                    return fail(input.source === 'ticket' ? 'unit start: ticket sources need a ref (the ticket key)' : 'unit start: nothing to derive an id from; pass text, ref or id');
                }
                if (!isSafeId(id))
                    return invalidIds('start', [id]);
                const modeName = input.mode ?? 'thorough';
                try {
                    resolveMode(modeName, ctx.config.config);
                }
                catch (e) {
                    const known = [...Object.keys(BUILT_IN_MODES), ...Object.keys(ctx.config.config.modes ?? {}).filter((m) => !(m in BUILT_IN_MODES))];
                    return fail(`unit start: ${e instanceof Error ? e.message : String(e)}; known modes: ${known.join(', ')}`);
                }
                // A derived id stands for its content, so a repeat has to bring the same content (R40).
                const derived = input.id === undefined && input.source !== 'ticket';
                fetchBefore(ctx, true); // a unit made elsewhere is claimed, not created again
                const isNew = !loadUnit(ctx, id, { materialize: false, ns });
                // Read the source for a new unit or a derived id; whether it is new is decided again under the write lock.
                let pinned = null;
                if (isNew || derived) {
                    try {
                        pinned = pinnedText(input.source, input.text, input.ref);
                    }
                    catch (e) {
                        return fail(`unit start: cannot read source file: ${e instanceof Error ? e.message : String(e)}`);
                    }
                }
                let create;
                if (isNew) {
                    const created = {
                        source: { kind: input.source, ref: input.ref ?? null, pinned: pinned !== null },
                        mode: modeName,
                        base_branch: ctx.config.config.repos?.[ns]?.base_branch ?? defaultBranch(ctx.cwd),
                        tracked: Boolean(input.id) || input.source === 'ticket',
                        kind: 'unknown',
                    };
                    const started = note(`unit started from ${input.source}${input.ref ? ` ${input.ref}` : ''} in mode ${modeName}`);
                    create = { created, source: pinned, more: [started] };
                }
                const content = derived && pinned?.trim() ? pinned : null;
                // Runs under the write lock, on the state a claim would be appended to.
                const admitExisting = (existingState) => {
                    if (isDone(existingState))
                        throw new StartRefusedError('is finished');
                    if (content !== null && content !== readSharedDoc(ctx.vault, existingState, 'source.md')) {
                        throw new StartRefusedError('exists with a different source');
                    }
                };
                let started;
                try {
                    started = claimUnit(ctx, { id, ns }, { acknowledge: input.acknowledge, create, admitExisting });
                }
                catch (e) {
                    if (e instanceof StartRefusedError)
                        return refuseStart(id, e.message);
                    throw e;
                }
                const { unit, outcome, info, sync } = started;
                const { state } = unit;
                const existing = outcome !== 'created';
                const data = { id, repo: ns, tracked: state.tracked, stage: state.stage, mode: safeText(state.mode), pinned: state.source.pinned, dir: unit.dir, existing, warnings: shownWarnings(info), ...syncData(sync) };
                if (existing) {
                    const summary = `unit ${idText(id)} already exists; ${OUTCOME_WORDS[outcome]}`;
                    return result([`${summary}. Its source and mode are unchanged.`, ...tentativeLines(sync), ...infoLines(info)].join('\n'), envelope(true, summary, data, briefNext(id, `existing unit at ${state.stage}`)));
                }
                return result([`Started ${statusLine(state)}.`, ...tentativeLines(sync), ...infoLines(info)].join('\n'), envelope(true, `unit ${id} started`, data, briefNext(id, 'unit created at define')));
            },
        }),
        status: action({
            describe: 'One-line status of a unit, with who holds its claim.',
            schema: z.object({ id: z.string().optional().describe('Unit id; defaults to the unit implied by the current branch.') }),
            handler: async (input, ctx) => {
                const unit = resolveUnit(ctx, input.id, { materialize: false });
                if (!unit)
                    return input.id ? notFound(input.id, ctx) : fail('unit status: no id given and none implied by the current branch');
                const s = unit.state;
                const holder = s.claim ? holderLabel(s.claim, sharedNames(loadTeamView(ctx, { ns: unit.ns, files: false }).units.values())) : null;
                const line = `${statusLine(s)} · ${heldBy(holder)}`;
                return result(line, envelope(true, line, { id: s.id, stage: s.stage, cycle: s.cycle, ...shownFields(s), worktree: s.worktree, tracked: s.tracked, holder }));
            },
        }),
        list: action({
            describe: 'List every unit in the current repo namespace, with who holds each claim.',
            schema: z.object({}),
            handler: async (_input, ctx) => {
                const ns = toolNamespace(ctx);
                const loaded = listUnitIds(ctx.vault, ns)
                    .map((id) => loadUnit(ctx, id, { materialize: false, ns }))
                    .filter((u) => u !== null);
                const shared = sharedNames(loaded.map((u) => u.state));
                const units = loaded.map((u) => ({
                    id: u.id, stage: u.state.stage, cycle: u.state.cycle, ...shownFields(u.state),
                    holder: u.state.claim ? holderLabel(u.state.claim, shared) : null,
                }));
                const text = units.length
                    ? units.map((u) => `${u.id} · ${u.stage} · cycle ${u.cycle} · ${u.mode} · ${u.branch ?? 'no branch'} · ${heldBy(u.holder)}`).join('\n')
                    : `No units in ${ns}.`;
                return result(text, envelope(true, `${units.length} unit(s) in ${ns}`, { namespace: ns, units }));
            },
        }),
        brief: action({
            describe: 'Render the brief for a stage: header, roles, config problems, source, then stage material.',
            schema: z.object({
                id: z.string().optional().describe('Unit id; defaults to the unit implied by the current branch.'),
                stage: z.string().optional().describe("Stage or flow name; defaults to the unit's current stage."),
                quiet: z.boolean().optional().describe('Suppress the single-stage stop banner (conductor dispatches).'),
            }),
            handler: async (input, ctx) => {
                const unit = resolveUnit(ctx, input.id);
                if (input.id && !unit)
                    return notFound(input.id, ctx);
                const stageName = input.stage ?? unit?.state.stage;
                if (!stageName)
                    return fail('unit brief: no stage given and no unit to take it from');
                const entry = stageEntry(stageName);
                if (!entry)
                    return fail(`unit brief: unknown stage "${stageName}"; stages: ${CORE_ORDER.join(', ')} and the standalone flows`);
                if (!entry.standalone && !unit)
                    return fail(`unit brief: stage ${stageName} needs a unit; pass id or check out its branch`);
                const ns = toolNamespace(ctx);
                let gates = [];
                if (unit && isCoreStage(stageName))
                    gates = await gatesFor(stageName, unit, ctx, modeOf(unit.state, ctx));
                const repoProfile = own(ctx.config.config.repos, unit?.state.repo ?? ns);
                const docs = selectDocs(ctx.config.kits ?? [], { tags: repoProfile?.tags ?? [], capabilities: (repoProfile?.capabilities ?? {}) });
                const header = buildHeader({ state: unit?.state ?? null, stage: stageName, config: ctx.config, namespace: ns, root: ctx.root, gates, docs, baseBranch: defaultBranch(ctx.cwd) });
                const briefCtx = { state: unit?.state ?? null, config: ctx.config, header, vault: ctx.vault, root: ctx.root, quiet: input.quiet ?? false, unitDir: unit?.dir ?? null, cwd: ctx.cwd, env: ctx.env };
                const text = renderBrief(briefCtx);
                return result(text, envelope(true, `brief for ${stageName}${unit ? ` (${unit.id})` : ''}`, { unit: unit?.id ?? null, stage: stageName, gates: header.gates, config_errors: header.config_errors.length }));
            },
        }),
        advance: action({
            describe: 'Move a unit to its next stage when the current stage gates allow it; otherwise list the remedies. Someone who does not hold the claim takes it first, after the pre-start check.',
            schema: z.object({
                id: z.string().describe('Unit id.'),
                to: z.string().optional().describe('Explicit target core stage; defaults to the routed next stage.'),
                acknowledge: acknowledgeParam,
            }),
            handler: async (input, ctx) => {
                fetchBefore(ctx);
                let unit = loadUnit(ctx, input.id);
                if (!unit)
                    return notFound(input.id, ctx);
                unit = refreshIfTentative(ctx, unit); // a tentative claim may have lost: decide on the team's state (R80)
                if (input.to !== undefined && !isCoreStage(input.to))
                    return fail(`unit advance: unknown target stage "${input.to}"; core stages: ${CORE_ORDER.join(', ')}`);
                if (unit.state.stage === 'wrap_up')
                    return fail(`unit ${unit.id} is already closed`);
                // A holder is never asked again. Anyone else claims before the gates run, and advances from the claimed state.
                let info = [];
                let sync = null;
                if (!canWrite(ctx, unit))
                    ({ unit, info, sync } = claimUnit(ctx, unit, { acknowledge: input.acknowledge }));
                const { state } = unit;
                const mode = modeOf(state, ctx);
                const to = input.to ?? nextStageFor(state.stage, routing(state, ctx, mode));
                if (!to)
                    return fail(`unit ${state.id}: no stage after ${state.stage}`);
                // Going back to build from review is a retry, not a promotion: no gates.
                const correction = to === 'build' && state.stage === 'review';
                const gates = correction ? [] : await gatesForMove(state.stage, to, unit, ctx, mode);
                const verdict = transitionAllowed(gates);
                if (!verdict.ok) {
                    const lines = [`Cannot leave ${state.stage}: ${verdict.blocking.length} blocking gate(s).`, ...verdict.blocking.map((g) => `- ${g.id}: ${g.remedy ?? 'no remedy given'}`)];
                    return result(lines.join('\n'), envelope(false, `advance blocked at ${state.stage}`, { id: state.id, stage: state.stage, blocking: verdict.blocking, warnings: verdict.warnings }));
                }
                const at = ctx.now().toISOString();
                const { state: planned, from, cycleIncremented: afterRevise } = applyTransition(state, to, at);
                const next = record(ctx, unit, [
                    { type: 'stage.advanced', data: { to } },
                    note(`advance: ${from} -> ${to}${afterRevise ? ` (cycle ${planned.cycle})` : ''}`),
                ]).state;
                const warn = verdict.warnings.length ? ` Warnings: ${verdict.warnings.map((g) => g.id).join(', ')}.` : '';
                const claimed = sync ? { claimed: true, ...syncData(sync) } : {};
                return result([`${state.id}: ${from} -> ${to}.${warn}`, ...(sync ? tentativeLines(sync) : []), ...infoLines(info)].join('\n'), envelope(true, `advanced ${from} -> ${to}`, { id: state.id, from, to, cycle: next.cycle, warnings: verdict.warnings, ...claimed }, briefNext(state.id, `now at ${to}`)));
            },
        }),
        report: action({
            describe: 'Store a stage report (outcome, summary, questions, verdict, artifacts) for the current cycle, or for a standalone flow at any stage; wrap_up done also releases the claim.',
            schema: z.object({
                id: z.string().describe('Unit id.'),
                stage: z.string().describe(`Stage the report is for: the current stage, or a standalone flow (${REPORT_FLOWS.join(', ')}).`),
                outcome: z.enum(['done', 'blocked', 'failed']),
                summary: z.string().min(1),
                questions: z.array(z.string()).optional(),
                verdict: z.enum(['ship', 'needs_attention', 'not_ready']).optional(),
                artifacts: z.record(z.string(), z.string()).optional(),
            }),
            handler: async (input, ctx) => {
                const unit = loadUnit(ctx, input.id);
                if (!unit)
                    return notFound(input.id, ctx);
                requireClaim(ctx, unit);
                const flow = REPORT_FLOWS.includes(input.stage);
                const late = !flow && input.stage === 'build' ? lateBuildCycle(unit.state) : null;
                if (!flow && input.stage !== unit.state.stage && late === null)
                    return fail(`unit report: ${unit.id} is at ${unit.state.stage}, not ${safeText(input.stage)}`);
                const report = { stage: input.stage, cycle: late ?? unit.state.cycle, outcome: input.outcome, summary: input.summary, questions: input.questions ?? [], artifacts: input.artifacts ?? {}, at: ctx.now().toISOString(), ...(input.verdict ? { verdict: input.verdict } : {}), ...(late !== null ? { late: true } : {}) };
                const releases = input.stage === 'wrap_up' && input.outcome === 'done';
                const drafts = [
                    { type: 'report.recorded', data: { report } },
                    note(`report ${input.stage}: ${input.outcome}${input.verdict ? ` (${input.verdict})` : ''} — ${input.summary}`),
                ];
                // Released after the report: the holder's drafts come first, and any captured docs follow in the same commit.
                if (releases)
                    drafts.push({ type: 'claim.released', data: { reason: 'done' } });
                record(ctx, unit, drafts);
                // A flow has nothing to route.
                const next = !flow
                    ? [{ tool: 'unit', action: 'route', why: 'ask the engine what to do next' }]
                    : input.outcome === 'done'
                        ? [{ tool: 'unit', action: 'release', why: 'release the unit if it was claimed for this flow' }]
                        : [];
                return result(`Report stored for ${input.stage} (${input.outcome}${input.verdict ? `, ${input.verdict}` : ''}).${releases ? ' Claim released.' : ''}`, envelope(true, `report ${input.outcome}`, { id: unit.id, report }, next));
            },
        }),
        route: action({
            describe: 'Decide the next stage from the reports (proceed, retry, blocked, done); applies the move when gates allow it.',
            schema: z.object({ id: z.string().describe('Unit id.') }),
            handler: async (input, ctx) => {
                const unit = loadUnit(ctx, input.id);
                if (!unit)
                    return notFound(input.id, ctx);
                const mode = modeOf(unit.state, ctx);
                const browserUi = hasCapability(ctx.config.config, unit.state.repo, 'browser_ui');
                const route = routeNext(unit.state, mode, browserUi);
                const from = unit.state.stage;
                const base = { id: unit.id, from, ...route };
                if (route.decision === 'blocked') {
                    const questions = route.questions.map(questionText);
                    return result([`Blocked at ${from}.`, ...questions.map((q) => `- ${q}`)].join('\n'), envelope(false, `blocked at ${from}`, { ...base, questions }));
                }
                if (route.decision === 'done')
                    return result(`${unit.id} is done.`, envelope(true, 'done', base, [{ tool: 'digest', action: 'wrapup', why: 'render the wrap-up for the user' }]));
                const next = route.next;
                if (next !== from) {
                    requireClaim(ctx, unit); // a move is a write; gate commands run after this
                    if (route.decision === 'proceed') {
                        const gates = await gatesForMove(from, next, unit, ctx, mode);
                        const verdict = transitionAllowed(gates);
                        if (!verdict.ok) {
                            const questions = verdict.blocking.map((g) => `${g.id}: ${g.remedy ?? 'gate failing'}`);
                            return result([`Cannot leave ${from}: gates failing.`, ...questions.map((q) => `- ${q}`)].join('\n'), envelope(false, `blocked at ${from} by gates`, { ...base, next: from, decision: 'blocked', questions, blocking: verdict.blocking }));
                        }
                    }
                    const at = ctx.now().toISOString();
                    const { state: moved, cycleIncremented } = applyTransition(unit.state, next, at);
                    record(ctx, unit, [
                        { type: 'stage.advanced', data: { to: next } },
                        note(`route: ${from} -> ${next} (${route.decision})${cycleIncremented ? ` cycle ${moved.cycle}` : ''}`),
                    ]);
                }
                const why = route.decision === 'retry' ? `retry at ${next}; request its brief with quiet: true and dispatch` : `dispatch ${next}; request its brief with quiet: true`;
                return result(`${route.decision}: ${next}${route.verdict ? ` (verdict ${route.verdict})` : ''}.`, envelope(true, `${route.decision} -> ${next}`, base, briefNext(unit.id, why)));
            },
        }),
        answer: action({
            describe: "Store the user's answers to blocked questions; only the unit's owner answers, from any of their sessions.",
            schema: z.object({ id: z.string().describe('Unit id.'), answers: z.record(z.string(), z.string()).describe('question -> answer') }),
            handler: async (input, ctx) => {
                const unit = loadUnit(ctx, input.id);
                if (!unit)
                    return notFound(input.id, ctx);
                const drafts = [
                    { type: 'answers.recorded', data: { answers: input.answers } },
                    ...Object.entries(input.answers).map(([q, a]) => note(`answer: ${q} -> ${a}`)),
                ];
                // The owner may answer from a session without the claim, and capturing docs would need it.
                const { state } = record(ctx, unit, drafts, { captureDocs: false });
                // Earlier holders' answers are in there too.
                const answers = Object.fromEntries(Object.entries(state.answers).slice(-MAX_LISTED).map(([q, a]) => [safeText(q, 200), safeText(a, 200)]));
                const open = openQuestions(state).length;
                const still = open ? ` ${open} question(s) still open: an answer's key is the question's exact text.` : '';
                return result(`Stored ${Object.keys(input.answers).length} answer(s).${still}`, envelope(true, 'answers stored', { id: unit.id, answers }, [{ tool: 'unit', action: 'route', why: 'route again with the answers in state' }]));
            },
        }),
        link: action({
            describe: 'Record batch siblings symmetrically on every unit in the group.',
            schema: z.object({ id: z.string().describe('Unit id.'), related: z.array(z.string().min(1)).min(1).describe('Sibling unit ids in the same batch group.') }),
            handler: async (input, ctx) => {
                const ids = [...new Set([input.id, ...input.related])];
                const units = ids.map((id) => ({ id, unit: loadUnit(ctx, id, { materialize: false }) }));
                const missing = units.filter((u) => !u.unit).map((u) => u.id);
                if (missing.length)
                    return fail(`unit link: unknown unit(s): ${missing.join(', ')}`);
                for (const { unit } of units)
                    requireClaim(ctx, unit); // all of them, before writing any
                for (const { id, unit } of units) {
                    const siblings = [...new Set([...(unit.state.siblings ?? []), ...ids.filter((x) => x !== id)])].sort();
                    record(ctx, unit, [{ type: 'field.set', data: { field: 'siblings', value: siblings } }, note(`batch siblings: ${siblings.join(', ')}`)]);
                }
                return result(`Linked ${ids.join(', ')} as batch siblings.`, envelope(true, `${ids.length} units linked`, { ids }));
            },
        }),
        claim: action({
            describe: 'Claim a unit for this agent, or take it over once the user accepted the warnings; a holder just succeeds.',
            schema: z.object({ id: z.string().describe('Unit id.'), acknowledge: acknowledgeParam }),
            handler: async (input, ctx) => {
                fetchBefore(ctx, true); // decide on what the team has, not on what this machine last saw
                const found = loadUnit(ctx, input.id, { materialize: false });
                if (!found)
                    return notFound(input.id, ctx);
                const { unit, outcome, info, sync } = claimUnit(ctx, found, { acknowledge: input.acknowledge });
                const summary = `unit ${idText(unit.id)} ${OUTCOME_WORDS[outcome]}`;
                const acknowledged = (unit.state.claim?.acknowledged ?? []).slice(0, MAX_LISTED).map((code) => safeText(code));
                const data = { id: unit.id, outcome, acknowledged, stage: unit.state.stage, warnings: shownWarnings(info), ...syncData(sync) };
                return result([`${summary}.`, ...tentativeLines(sync), ...infoLines(info)].join('\n'), envelope(true, summary, data, briefNext(unit.id, summary)));
            },
        }),
        release: action({
            describe: "Give up this agent's claim on a unit; only the holder releases.",
            schema: z.object({ id: z.string().describe('Unit id.') }),
            handler: async (input, ctx) => {
                const found = loadUnit(ctx, input.id);
                if (!found)
                    return notFound(input.id, ctx);
                const unit = refreshIfTentative(ctx, found); // a claim that lost a race is not ours to release (R80)
                if (!canWrite(ctx, unit))
                    return releaseRefused(unit, ctx);
                record(ctx, unit, [{ type: 'claim.released', data: { reason: 'manual' } }]);
                const summary = `unit ${idText(unit.id)} released`;
                return result(`${summary}.`, envelope(true, summary, { id: unit.id }));
            },
        }),
        depend: action({
            describe: 'Set the units this one waits on (replaces the list; empty clears it). Asks first (needs_confirmation) when a new dependency is unfinished; returns the current warnings for information.',
            schema: z.object({
                id: z.string().describe('Unit id.'),
                on: z.array(z.string()).max(MAX_DEPENDS).describe(`Ids of the units this one waits on, at most ${MAX_DEPENDS}.`),
                acknowledge: acknowledgeParam,
            }),
            handler: async (input, ctx) => {
                const unit = loadUnit(ctx, input.id);
                if (!unit)
                    return notFound(input.id, ctx);
                const on = [...new Set(input.on)];
                const unsafe = on.filter((id) => !isSafeId(id));
                if (unsafe.length)
                    return invalidIds('depend', unsafe);
                if (on.includes(unit.id))
                    return fail(`unit depend: ${idText(unit.id)} cannot wait on itself`);
                requireClaim(ctx, unit);
                const actor = actorOf(ctx);
                const stale = staleMinutesOf(ctx.config.config);
                // Only a dependency this call adds asks (R62): one already recorded was accepted when it was added.
                const added = addedDependencies(on, unit.state.depends ?? []);
                const asks = unfinishedDependencies(unit.id, added, loadTeamView(ctx, { ns: unit.ns }), ctx.now(), stale);
                if (asks.length && input.acknowledge !== ackToken(unit.id, actor, asks))
                    throw new ClaimRequiredError(unit.id, actor, asks, 'acknowledge');
                const acknowledged = asks.map((w) => w.code);
                const data = acknowledged.length ? { on, acknowledged } : { on };
                const { state } = record(ctx, unit, [{ type: 'depends.set', data }, note(`waits on: ${on.map(idText).join(', ') || 'nothing'}`)]);
                const listed = list(on.map(idText)) || 'nothing';
                const warnings = checkStart(unit.id, actor, loadTeamView(ctx, { ns: unit.ns }), ctx.now(), stale);
                const lines = [`${idText(unit.id)} waits on ${listed}.`];
                if (warnings.length)
                    lines.push('', 'For information:', ...warnings.map((w) => `- ${w.message}`));
                return result(lines.join('\n'), envelope(true, `waits on ${on.length} unit(s)`, { id: unit.id, depends: (state.depends ?? []).slice(0, MAX_LISTED).map(idText), warnings: shownWarnings(warnings) }));
            },
        }),
        check: action({
            describe: 'Run the pre-start check without writing: the warnings, and the token that claim or start would accept.',
            schema: z.object({ id: z.string().describe('Unit id; it does not have to exist yet.') }),
            handler: async (input, ctx) => {
                if (!isSafeId(input.id))
                    return invalidIds('check', [input.id]);
                fetchBefore(ctx);
                const view = loadTeamView(ctx);
                if (view.unreadable?.has(input.id))
                    return fail(unreadableUnit(input.id).message);
                const args = [input.id, actorOf(ctx), view, ctx.now(), staleMinutesOf(ctx.config.config)];
                const warnings = checkStart(...args);
                // Only someone who would be asked gets a token: a holder or a resuming session never is.
                const asks = decideClaim(...args).kind === 'confirm';
                const acknowledge = asks ? ackToken(input.id, actorOf(ctx), warnings) : null;
                const exists = view.units.has(input.id);
                const lines = asks
                    ? [...askUserLines(warnings.filter(asksUser)), ...infoLines(warnings.filter((w) => !asksUser(w))), '', `Only if the user says to go ahead, pass acknowledge "${acknowledge}" to unit ${exists ? 'claim' : 'start'}.`]
                    : warnings.length ? infoLines(warnings).slice(1) : [`No warnings for ${idText(input.id)}.`];
                return result(lines.join('\n'), envelope(true, `${warnings.length} warning(s)`, { id: input.id, exists, warnings: shownWarnings(warnings), acknowledge }));
            },
        }),
    },
});
