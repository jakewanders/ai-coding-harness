import type { ToolContext } from '../registry/tools.js';
import { type StartWarning } from '../team/check.js';
import { type Actor } from '../team/identity.js';
import { type ClaimSync } from '../team/wiring.js';
import { type EventData, type EventDraft } from './events.js';
import { namespaceFor, toolNamespace, type NamespaceContext } from './namespace.js';
import { ScreenError, screenOutgoing } from './screen.js';
import type { UnitState } from './state.js';
export { ScreenError, screenOutgoing, namespaceFor, toolNamespace, type NamespaceContext };
export type UnitCreatedData = EventData<'unit.created'>;
/** What loadUnit could not apply or chose not to overwrite. */
export interface LoadNotes {
    /** Event files or events replay skipped, with the reason. */
    skipped: Array<{
        ref: string;
        reason: string;
    }>;
    /** Docs refused by materialize (outside the unit's own docs, reached through a symlink, or not a file). */
    rejected: string[];
    /** Docs edited locally and not yet captured, so the store version was not copied in. */
    keptLocal: string[];
}
export interface LoadedUnit {
    id: string;
    /** The unit's local working directory (shared docs materialized here). */
    dir: string;
    state: UnitState;
    ns: string;
    notes?: LoadNotes;
}
/** The acting person: ctx.actor when set, else resolved from git config / HARNESS_IDENTITY. */
export declare function actorOf(ctx: ToolContext): Actor;
/** Ids of every unit under the namespace that has an events/ directory, sorted. */
export declare function listUnitIds(storeRoot: string, ns: string): string[];
export interface LoadOptions {
    /** Copy shared docs into the working directory (default true). False is read-only: replay and local overlay only. */
    materialize?: boolean;
    /** Namespace; defaults to the cwd's. */
    ns?: string;
}
/**
 * Load a unit: read its events in history order, replay them, overlay local
 * data (worktree), and (unless `materialize: false`) materialize shared docs
 * into the working directory. Null when the unit has no events or no unit.created.
 */
export declare function loadUnit(ctx: NamespaceContext & Pick<ToolContext, 'vault'>, id: string, opts?: LoadOptions): LoadedUnit | null;
/**
 * Before writing on a tentative claim, fetch (forced) so the write is judged on what the team has (R80). Returns
 * the unit reloaded when anything was fetched. Offline, the fetch fails and the unit is returned as it was: the
 * claim stays tentative and the write goes ahead as before. A confirmed claim costs one local git call, no fetch.
 */
export declare function refreshIfTentative(ctx: ToolContext, unit: LoadedUnit): LoadedUnit;
/**
 * Record events for one ledger entry (`<ns>/ledger/<id>/events`) in one
 * commit, through the same redaction and screen as unit writes. Throws
 * ScreenError (nothing written) on a screen hit.
 */
export declare function recordLedger(ctx: ToolContext, ns: string, ledgerId: string, drafts: EventDraft[], opts?: {
    message?: string;
}): void;
/** Whether the actor may record work on the unit as loaded: holds it, or would resume it. Writes nothing. */
export declare function canWrite(ctx: ToolContext, unit: Pick<LoadedUnit, 'state'>): boolean;
/**
 * The preflight every writing action runs BEFORE its side effects (files, git, commands). Throws
 * ClaimRequiredError, or the stale-edit refusal (R41), and writes nothing. record decides again under the lock
 * whatever this said.
 */
export declare function requireClaim(ctx: ToolContext, unit: LoadedUnit): void;
export interface RecordOptions {
    /**
     * False records the drafts alone and leaves changed docs in the working directory. For writes allowed to someone
     * who does not hold the claim (the owner's answer, a heartbeat): capturing docs always needs the claim.
     */
    captureDocs?: boolean;
    /**
     * True re-checks the claim even when the drafts are only notes: for a writer that had a side effect (R45). A bare
     * note, like `digest history`, stays claim-free.
     */
    needsClaim?: boolean;
}
/**
 * Record events for a unit: capture changed shared docs from its working
 * directory, enforce the claim (§7.4), screen everything, append one commit,
 * and return the reloaded unit. The claim is judged under the write lock on the
 * state being appended to; a resuming session's claim.taken leads the commit.
 * Throws ClaimRequiredError, NotOwnerError, ScreenError or the stale-edit refusal (nothing written); a
 * commit failure propagates and leaves the docs uncaptured.
 */
export declare function record(ctx: ToolContext, unit: {
    id: string;
    ns: string;
    dir: string;
}, drafts: EventDraft[], opts?: RecordOptions): LoadedUnit;
/** What a new unit starts with. */
export interface NewUnit {
    created: UnitCreatedData;
    source: string | null;
    more?: EventDraft[];
}
/** The error for a unit whose history yields no state: it is neither free to claim nor free to create. */
export declare function unreadableUnit(id: string): Error;
/**
 * Create a unit: unit.created, then any `more` drafts (e.g. a history.note),
 * plus its pinned source.md when given, in one commit. Refuses an existing unit.
 * No pre-start check: `unit start` goes through claimUnit.
 */
export declare function createUnit(ctx: ToolContext, ns: string, id: string, created: UnitCreatedData, source: string | null, more?: EventDraft[]): LoadedUnit;
export type ClaimOutcome = 'created' | 'claimed' | 'resumed' | 'held';
/**
 * Claim a unit, or create and claim it when `create` is given and it does not exist. The check, the takeover
 * target and the exists check are all evaluated under the write lock, so of several racing callers exactly one
 * takes the claim. Throws ClaimRequiredError (nothing written) while there are warnings `acknowledge` does not match.
 * `admitExisting` sees an existing unit's state under the lock, before any decision; throwing there writes nothing.
 * `info` holds the warnings that only inform (R63), for the caller to show with its success.
 */
export declare function claimUnit(ctx: ToolContext, unit: {
    id: string;
    ns: string;
}, opts?: {
    acknowledge?: string;
    create?: NewUnit;
    admitExisting?: (state: UnitState) => void;
}): {
    unit: LoadedUnit;
    outcome: ClaimOutcome;
    info: StartWarning[];
    sync: ClaimSync;
};
/** How often a heartbeat is recorded at most (§7.4): an agent's `activity` once its last event here is older. */
export declare const HEARTBEAT_MINUTES = 15;
/** Whether the actor holds the unit's claim (this session) and its last event on it is older than the heartbeat. */
export declare function heartbeatDue(state: UnitState, actor: Pick<Actor, 'email' | 'agent'>, now: Date): boolean;
/**
 * A heartbeat (§7.4): one `activity` event, when the actor holds the claim in this very session and its last event
 * on the unit is older than HEARTBEAT_MINUTES, decided again under the write lock. Never a resume (a session that
 * does not hold the claim records nothing), never docs, never a fetch, never a materialized workdir. A busy write
 * lock is not waited for: `waitMs` (default 0) bounds it, and this throws, writing nothing. A commit asks for the
 * background push like any write. True when it recorded.
 */
export declare function recordHeartbeat(ctx: ToolContext, unit: {
    id: string;
    ns: string;
}, opts?: {
    waitMs?: number;
}): boolean;
