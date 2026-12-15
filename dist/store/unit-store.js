import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { asksUser, checkStart, idText, safeText } from '../team/check.js';
import { holdsClaim, lastActivity, staleMinutesOf } from '../team/claims.js';
import { ClaimRequiredError, NotOwnerError, decideClaim, decideWrite, needsClaim } from '../team/decide.js';
import { resolveActor } from '../team/identity.js';
import { loadTeamView } from '../team/view.js';
import { claimUnpushed, fetchBefore, pushClaim, syncAfterWrite } from '../team/wiring.js';
import { EventSchema, newEventId } from './events.js';
import { ID_RULE, MAX_ID, isSafeId, isSafeNamespace, readLocal, workdirFor, workdirPath } from './local.js';
import { ensureStore, eventsDir, ledgerEventsDir, readEvents, withWriteLock } from './log.js';
import { namespaceFor, toolNamespace } from './namespace.js';
import { replayUnit } from './replay.js';
import { ScreenError, dataItems, redactOutgoing, screenOutgoing } from './screen.js';
import { captureDocs, markCaptured, materialize, staleDocs } from './workdir.js';
export { ScreenError, screenOutgoing, namespaceFor, toolNamespace };
/** The acting person: ctx.actor when set, else resolved from git config / HARNESS_IDENTITY. */
export function actorOf(ctx) {
    return ctx.actor ?? resolveActor(ctx.cwd, ctx.env);
}
/** Ids of every unit under the namespace that has an events/ directory, sorted. */
export function listUnitIds(storeRoot, ns) {
    const dir = path.join(storeRoot, ns, 'units');
    if (!fs.existsSync(dir))
        return [];
    return fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && isSafeId(e.name) && fs.existsSync(path.join(dir, e.name, 'events')))
        .map((e) => e.name)
        .sort();
}
function hasStore(root) {
    return fs.existsSync(path.join(root, '.git'));
}
function replayed(root, ns, id) {
    const { events, skipped: unreadable } = readEvents(root, eventsDir(root, ns, id));
    const { state, skipped } = replayUnit(events, { repo: ns, unit: id });
    return {
        events,
        state,
        skipped: [...unreadable.map((s) => ({ ref: s.file, reason: s.reason })), ...skipped.map((s) => ({ ref: s.id, reason: s.reason }))],
    };
}
/**
 * Load a unit: read its events in history order, replay them, overlay local
 * data (worktree), and (unless `materialize: false`) materialize shared docs
 * into the working directory. Null when the unit has no events or no unit.created.
 */
export function loadUnit(ctx, id, opts = {}) {
    if (!isSafeId(id) || !hasStore(ctx.vault))
        return null;
    const ns = opts.ns ?? toolNamespace(ctx);
    const { events, state, skipped } = replayed(ctx.vault, ns, id);
    if (events.length === 0 || state === null)
        return null;
    const write = opts.materialize ?? true;
    const dir = write ? workdirFor(ctx.env, ns, id) : workdirPath(ctx.env, ns, id);
    const withLocal = { ...state, worktree: readLocal(dir, ctx.env).worktree };
    const { rejected, keptLocal } = write ? materialize(ctx.vault, dir, withLocal) : { rejected: [], keptLocal: [] };
    const loaded = { id, dir, state: withLocal, ns };
    if (skipped.length || rejected.length || keptLocal.length)
        loaded.notes = { skipped, rejected, keptLocal };
    return loaded;
}
/** `count` distinct event ids that sort in creation order (shared timestamp, ascending suffix). */
function orderedIds(at, actor, count, taken) {
    for (let attempt = 0; attempt < 8; attempt++) {
        const start = randomBytes(2).readUInt16BE(0) % (0x10000 - count);
        const ids = Array.from({ length: count }, (_, i) => newEventId(at, actor, () => (start + i).toString(16).padStart(4, '0')));
        if (!ids.some(taken))
            return ids;
    }
    throw new Error('could not allocate unique event ids');
}
/**
 * Run `fn` holding the write lock. A turn that committed asks for a push once the lock is released (§7.3 step 3),
 * unless `push: 'claim'` says the caller pushes in the foreground itself. A sync failure never fails the write.
 */
function underLock(ctx, fn, opts = {}) {
    const actor = actorOf(ctx); // resolving can spawn git: not under the lock
    let committed = false;
    try {
        return withWriteLock(ctx.vault, (append) => fn({
            root: ctx.vault,
            actor,
            at: ctx.now(),
            append: (...args) => {
                append(...args);
                committed = true;
            },
        }), opts.waitMs === undefined ? {} : { waitMs: opts.waitMs });
    }
    finally {
        // A commit asks for a push even when something after it failed: it is in the store either way (M3).
        if (committed && opts.push !== 'claim')
            syncAfterWrite(ctx);
    }
}
/**
 * Whether the actor holds the unit's claim and that claim is still only on this machine (tentative): it was made
 * offline, or its push has not landed. Such a claim may have lost a race the remote already decided (R80).
 */
function holdsTentative(ctx, unit, state, actor) {
    return holdsClaim(state, actor) && Boolean(state.claim.id) && claimUnpushed(ctx, unit.ns, unit.id, state.claim.id);
}
/**
 * Before writing on a tentative claim, fetch (forced) so the write is judged on what the team has (R80). Returns
 * the unit reloaded when anything was fetched. Offline, the fetch fails and the unit is returned as it was: the
 * claim stays tentative and the write goes ahead as before. A confirmed claim costs one local git call, no fetch.
 */
export function refreshIfTentative(ctx, unit) {
    if (!holdsTentative(ctx, unit, unit.state, actorOf(ctx)))
        return unit;
    const f = fetchBefore(ctx, true);
    if (!f?.fetched)
        return unit;
    return loadUnit(ctx, unit.id, { ns: unit.ns, materialize: false }) ?? unit;
}
/**
 * Build, validate, screen and commit events for one stream (a unit, or a
 * ledger entry) in a single commit. The caller holds the write lock. Event data has emails redacted (R18) and
 * everything passes the credential screen first. Docs (units only) become
 * doc.written events stored at `<ns>/units/<id>/docs/<name>/<event-id><ext>`.
 */
function commitStream(w, ns, stream, drafts, docs, message) {
    if (drafts.length === 0 && docs.length === 0)
        return false;
    const target = 'unit' in stream ? stream.unit : stream.ledger;
    if (!isSafeId(target))
        throw new Error(`invalid ${'unit' in stream ? 'unit' : 'ledger'} id ${JSON.stringify(target)}`);
    if (!isSafeNamespace(ns))
        throw new Error(`invalid namespace ${JSON.stringify(ns)}`);
    if ('ledger' in stream && docs.length)
        throw new Error('ledger entries carry no docs');
    const { root, actor, at } = w;
    const dir = 'unit' in stream ? eventsDir(root, ns, stream.unit) : ledgerEventsDir(root, ns, stream.ledger);
    const ids = orderedIds(at, actor, drafts.length + docs.length, (eid) => fs.existsSync(path.join(dir, `${eid}.json`)));
    const unitRel = path.posix.join(ns, 'units', target);
    const docFiles = docs.map((d, i) => {
        const eid = ids[drafts.length + i];
        return { ...d, eid, rel: path.posix.join(unitRel, 'docs', d.name, `${eid}${path.posix.extname(d.name)}`) };
    });
    const docDrafts = docFiles.map((d) => ({ type: 'doc.written', data: { name: d.name, file: d.rel } }));
    const build = (list) => list.map((d, i) => ({
        schema: 1,
        id: ids[i],
        repo: ns,
        ...('unit' in stream ? { unit: stream.unit } : { unit: null, ledger: stream.ledger }),
        type: d.type,
        at: at.toISOString(),
        actor,
        data: d.data,
    }));
    // The namespace and every path become committed paths, which deleting a file later never removes from history:
    // screen them before anything is written (R54).
    const pathScreen = screenOutgoing([
        { where: 'namespace', text: ns, kind: 'doc' },
        ...docFiles.map((d) => ({ where: `doc ${d.name} path`, text: d.rel, kind: 'doc' })),
    ]);
    if (!pathScreen.ok)
        throw new ScreenError(pathScreen.findings);
    const raw = build([...drafts, ...docDrafts]);
    for (const ev of raw) {
        const p = EventSchema.safeParse(ev);
        if (!p.success)
            throw new Error(`invalid ${ev.type} event: ${p.error.issues.map((i) => i.message).join('; ')}`);
    }
    const docItems = docFiles.map((d) => ({ where: `doc ${d.name}`, text: d.content, kind: 'doc' }));
    // Credentials first, on the UNREDACTED data: redaction can rewrite part of a
    // credential that sits right before an `@host` and hide it from the screen.
    // Data items are screened as 'doc' here so emails (redacted next) don't trip it.
    const credScreen = screenOutgoing([
        ...raw.flatMap((ev) => dataItems(ev.type, ev.data).map((it) => ({ ...it, kind: 'doc' }))),
        ...docItems,
    ]);
    if (!credScreen.ok)
        throw new ScreenError(credScreen.findings);
    const events = build([...redactOutgoing(drafts), ...docDrafts]);
    for (const ev of events) {
        const p = EventSchema.safeParse(ev);
        if (!p.success)
            throw new Error(`invalid ${ev.type} event: ${p.error.issues.map((i) => i.message).join('; ')}`);
    }
    const screen = screenOutgoing(events.flatMap((ev) => dataItems(ev.type, ev.data)));
    if (!screen.ok)
        throw new ScreenError(screen.findings);
    w.append(events, docFiles.map((d) => ({ rel: d.rel, content: d.content })), message);
    return true;
}
/**
 * Record events for one ledger entry (`<ns>/ledger/<id>/events`) in one
 * commit, through the same redaction and screen as unit writes. Throws
 * ScreenError (nothing written) on a screen hit.
 */
export function recordLedger(ctx, ns, ledgerId, drafts, opts = {}) {
    ensureStore(ctx.vault);
    underLock(ctx, (w) => commitStream(w, ns, { ledger: ledgerId }, drafts, [], opts.message));
}
const taken = (claim) => ({ type: 'claim.taken', data: claim });
/** The error for a write the actor may not make: the warnings to ask about, or none when the unit only has to be claimed. */
function refusal(ctx, ns, id, actor, now) {
    const warnings = checkStart(id, actor, loadTeamView(ctx, { ns }), now, staleMinutesOf(ctx.config.config)).filter(asksUser);
    return new ClaimRequiredError(id, actor, warnings, 'claim');
}
/** Whether the actor may record work on the unit as loaded: holds it, or would resume it. Writes nothing. */
export function canWrite(ctx, unit) {
    return decideWrite(unit.state, actorOf(ctx), ctx.now(), staleMinutesOf(ctx.config.config)).kind !== 'refused';
}
/**
 * The preflight every writing action runs BEFORE its side effects (files, git, commands). Throws
 * ClaimRequiredError, or the stale-edit refusal (R41), and writes nothing. record decides again under the lock
 * whatever this said.
 */
export function requireClaim(ctx, unit) {
    const actor = actorOf(ctx);
    const now = ctx.now();
    // On a tentative claim, fetch first and decide on what the team has, before any side effect runs (R80).
    const { state } = refreshIfTentative(ctx, unit);
    if (decideWrite(state, actor, now, staleMinutesOf(ctx.config.config)).kind === 'refused') {
        throw refusal(ctx, unit.ns, unit.id, actor, now);
    }
    refuseStale(ctx, unit, state, captureDocs(unit.dir));
}
/** Throw when a doc was edited from a version that is no longer the store's (R41). Nothing is written or lost. */
function refuseStale(ctx, unit, state, docs) {
    const stale = staleDocs(ctx.vault, unit.dir, state, docs);
    if (stale.length === 0)
        return;
    const shown = stale.slice(0, 5);
    const more = stale.length > shown.length ? ` and ${stale.length - shown.length} more` : '';
    const files = shown.map((name) => path.join(unit.dir, name));
    throw new Error(`${shown.join(', ')}${more} changed here from a version that is no longer the team store's current one, so nothing was written. ` +
        `To go on: save the edit in ${files.join(', ')} somewhere else, delete the file, ` +
        `call \`unit brief\` with id ${idText(unit.id)} to get the current version, then reapply the edit`);
}
/** Under the lock: throw unless the write is allowed, and return the drafts that must lead it (a silent resume). */
function admit(ctx, w, unit, state, drafts, work) {
    if (drafts.some((d) => d.type === 'answers.recorded')) {
        if (!state.claim)
            throw refusal(ctx, unit.ns, unit.id, w.actor, w.at);
        if (state.claim.email !== w.actor.email)
            throw new NotOwnerError(unit.id, state.claim);
    }
    if (!needsClaim(drafts, work))
        return [];
    const decision = decideWrite(state, w.actor, w.at, staleMinutesOf(ctx.config.config));
    if (decision.kind === 'refused')
        throw refusal(ctx, unit.ns, unit.id, w.actor, w.at);
    return decision.kind === 'resume' ? [taken(decision.claim)] : [];
}
/**
 * Record events for a unit: capture changed shared docs from its working
 * directory, enforce the claim (§7.4), screen everything, append one commit,
 * and return the reloaded unit. The claim is judged under the write lock on the
 * state being appended to; a resuming session's claim.taken leads the commit.
 * Throws ClaimRequiredError, NotOwnerError, ScreenError or the stale-edit refusal (nothing written); a
 * commit failure propagates and leaves the docs uncaptured.
 */
export function record(ctx, unit, drafts, opts = {}) {
    const notFound = () => new Error(`unit "${unit.id}" not found in ${unit.ns}`);
    if (!hasStore(ctx.vault))
        throw notFound();
    // On a tentative claim, see what the team decided first (R80): a claim that lost a race writes nothing more.
    const before = 'state' in unit ? unit.state : replayed(ctx.vault, unit.ns, unit.id).state;
    const actor = actorOf(ctx);
    const tentative = before !== null && holdsTentative(ctx, unit, before, actor);
    if (tentative)
        fetchBefore(ctx, true);
    underLock(ctx, (w) => {
        const { state } = replayed(ctx.vault, unit.ns, unit.id);
        if (!state)
            throw notFound();
        // Every write, notes included: the loser's events would otherwise land on the winner's unit.
        if (tentative && !holdsClaim(state, w.actor))
            throw refusal(ctx, unit.ns, unit.id, w.actor, w.at);
        const docs = opts.captureDocs === false ? [] : captureDocs(unit.dir);
        const lead = admit(ctx, w, unit, state, drafts, docs.length > 0 || opts.needsClaim === true);
        refuseStale(ctx, unit, state, docs);
        if (commitStream(w, unit.ns, { unit: unit.id }, [...lead, ...drafts], docs))
            markCaptured(unit.dir, docs);
    });
    return reload(ctx, unit.ns, unit.id);
}
function reload(ctx, ns, id) {
    const loaded = loadUnit(ctx, id, { ns });
    if (!loaded)
        throw new Error(`unit "${id}" could not be reloaded from ${ns}`);
    return loaded;
}
/** The error for an id the store does not accept. */
function invalidId(id) {
    return new Error(`invalid unit id "${safeText(id)}"; ${ID_RULE}`);
}
/** Two ids that differ only by case are one directory on macOS and Windows, so only the first may exist (R47). */
function refuseCaseVariant(id, known) {
    for (const other of known) {
        if (other !== id && other.toLowerCase() === id.toLowerCase()) {
            throw new Error(`unit "${id}" differs only by case from the existing unit "${safeText(other, MAX_ID)}"; use that id or choose another`);
        }
    }
}
/** The error for a unit whose history yields no state: it is neither free to claim nor free to create. */
export function unreadableUnit(id) {
    return new Error(`unit "${safeText(id, MAX_ID)}" has history that cannot be read by this version, so it cannot be started or claimed`);
}
/** Commit a new unit, under the lock so the exists check holds. `acknowledged` codes go on the creator's claim. */
function commitNew(w, ns, id, unit, acknowledged = []) {
    const { events, skipped } = readEvents(w.root, eventsDir(w.root, ns, id));
    if (events.length > 0 || skipped.length > 0) {
        throw new Error(`unit "${id}" already exists in ${ns}`);
    }
    // unit.created is itself the claim; a claim.taken by the same actor only adds the codes to it.
    const accepted = acknowledged.length ? [taken({ takeover_of: null, acknowledged })] : [];
    const drafts = [{ type: 'unit.created', data: unit.created }, ...accepted, ...(unit.more ?? [])];
    const docs = unit.source === null ? [] : [{ name: 'source.md', content: unit.source }];
    commitStream(w, ns, { unit: id }, drafts, docs, `unit: create ${id}`);
}
/**
 * Create a unit: unit.created, then any `more` drafts (e.g. a history.note),
 * plus its pinned source.md when given, in one commit. Refuses an existing unit.
 * No pre-start check: `unit start` goes through claimUnit.
 */
export function createUnit(ctx, ns, id, created, source, more = []) {
    if (!isSafeId(id))
        throw invalidId(id);
    ensureStore(ctx.vault);
    underLock(ctx, (w) => commitNew(w, ns, id, { created, source, more }));
    return reload(ctx, ns, id);
}
/**
 * After a claim's foreground push: when the remote has it, replay decides who won. Losing means a claim by another
 * agent (another person, or the same person's other session) now comes first: the caller gets needs_confirmation
 * with the warnings as they stand and their token, exactly as if the other claim had been there all along (§7.4).
 */
function refuseLostRace(ctx, unit, actor) {
    if (holdsClaim(unit.state, actor))
        return;
    const now = ctx.now();
    const warnings = checkStart(unit.id, actor, loadTeamView(ctx, { ns: unit.ns }), now, staleMinutesOf(ctx.config.config)).filter(asksUser);
    throw new ClaimRequiredError(unit.id, actor, warnings, 'acknowledge');
}
/**
 * Claim a unit, or create and claim it when `create` is given and it does not exist. The check, the takeover
 * target and the exists check are all evaluated under the write lock, so of several racing callers exactly one
 * takes the claim. Throws ClaimRequiredError (nothing written) while there are warnings `acknowledge` does not match.
 * `admitExisting` sees an existing unit's state under the lock, before any decision; throwing there writes nothing.
 * `info` holds the warnings that only inform (R63), for the caller to show with its success.
 */
export function claimUnit(ctx, unit, opts = {}) {
    const { id, ns } = unit;
    const { acknowledge, create, admitExisting } = opts;
    if (!isSafeId(id))
        throw invalidId(id);
    if (create)
        ensureStore(ctx.vault);
    let info = [];
    let actor = null;
    const outcome = underLock(ctx, (w) => {
        actor = w.actor;
        const view = loadTeamView(ctx, { ns });
        if (view.unreadable?.has(id))
            throw unreadableUnit(id);
        const exists = view.units.has(id);
        if (!exists && !create)
            throw new Error(`unit "${id}" not found in ${ns}`);
        if (exists)
            admitExisting?.(view.units.get(id));
        else
            refuseCaseVariant(id, [...view.units.keys(), ...(view.unreadable ?? [])]);
        const decision = decideClaim(id, w.actor, view, w.at, staleMinutesOf(ctx.config.config), acknowledge);
        if (decision.kind === 'confirm')
            throw new ClaimRequiredError(id, w.actor, decision.warnings, 'acknowledge');
        if (decision.kind === 'held')
            return 'held';
        if (decision.kind === 'take')
            info = decision.info;
        if (!exists) {
            commitNew(w, ns, id, create, decision.claim.acknowledged);
            return 'created';
        }
        commitStream(w, ns, { unit: id }, [taken(decision.claim)], [], `unit: claim ${id}`);
        return decision.kind === 'resume' ? 'resumed' : 'claimed';
    }, { push: 'claim' });
    // A claim is real only once others can see it: push now, and wait (§7.3 step 4). A held claim pushes too, so a
    // tentative one is confirmed (or found lost) by claiming again.
    const sync = pushClaim(ctx);
    const loaded = reload(ctx, ns, id);
    if (sync.state === 'confirmed')
        refuseLostRace(ctx, loaded, actor);
    return { unit: loaded, outcome, info, sync };
}
/** How often a heartbeat is recorded at most (§7.4): an agent's `activity` once its last event here is older. */
export const HEARTBEAT_MINUTES = 15;
/** Whether the actor holds the unit's claim (this session) and its last event on it is older than the heartbeat. */
export function heartbeatDue(state, actor, now) {
    if (!holdsClaim(state, actor))
        return false;
    const last = lastActivity(state, actor.email, actor.agent);
    const at = last === null ? NaN : Date.parse(last);
    return Number.isNaN(at) || now.getTime() - at > HEARTBEAT_MINUTES * 60_000;
}
/**
 * A heartbeat (§7.4): one `activity` event, when the actor holds the claim in this very session and its last event
 * on the unit is older than HEARTBEAT_MINUTES, decided again under the write lock. Never a resume (a session that
 * does not hold the claim records nothing), never docs, never a fetch, never a materialized workdir. A busy write
 * lock is not waited for: `waitMs` (default 0) bounds it, and this throws, writing nothing. A commit asks for the
 * background push like any write. True when it recorded.
 */
export function recordHeartbeat(ctx, unit, opts = {}) {
    if (!isSafeId(unit.id) || !hasStore(ctx.vault))
        return false;
    return underLock(ctx, (w) => {
        const { state } = replayed(ctx.vault, unit.ns, unit.id);
        if (!state || !heartbeatDue(state, w.actor, w.at))
            return false;
        return commitStream(w, unit.ns, { unit: unit.id }, [{ type: 'activity', data: {} }], [], `unit: activity ${unit.id}`);
    }, { waitMs: opts.waitMs ?? 0 });
}
