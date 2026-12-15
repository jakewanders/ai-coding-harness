import type { StageName } from '../store/state.js';
import { type UnitStatus } from '../team/claims.js';
export interface Card {
    id: string;
    project: string;
    title: string;
    status: UnitStatus;
    stage: StageName;
    stageIndex: number;
    cycle: number;
    owner: {
        email: string;
        name: string;
    } | null;
    lastActivityAt: string | null;
    signal: string | null;
    acknowledged: string[];
    unsynced: boolean;
    /** On a done card, who ended the claim: the last release or wrap_up done report, else the holder (R87). Else null. */
    finishedBy: {
        email: string;
        name: string;
    } | null;
}
export interface Snapshot {
    team: string | null;
    syncedAt: string | null;
    syncError: string | null;
    intervalSeconds: number;
    /** Done cards older than this many days are left out (they still count); null when every done unit has a card (R87, R88). */
    doneDays: number | null;
    projects: Array<{
        ns: string;
        counts: Record<UnitStatus, number>;
    }>;
    cards: Card[];
    people: Array<{
        email: string;
        name: string;
    }>;
    skipped: number;
}
export interface SnapshotOptions {
    now: Date;
    staleMinutes: number;
    /** Done cards older than this many days are left out (they still count). Default 14; null keeps every done card. */
    doneDays?: number | null;
    /** How often the server pulls the team repo. Default `team.poll_seconds`'s default. */
    intervalSeconds?: number;
}
/**
 * The board's snapshot of the whole team store (§7.6): one card per unit with its derived status (§7.4), owner,
 * title and most important signal; per-project counts; and the people who own cards. Reads the local clone only:
 * one `git ls-tree` for the namespaces, then per namespace one `git log` and one `git cat-file` for its units (R26)
 * and the same for its ledger (only to count skips), plus a few local ref reads for sync state. No network, nothing
 * written. Done units older than `doneDays` count in `counts` but get no card (R86: the page says how many are hidden).
 */
export declare function buildSnapshot(storeRoot: string, opts: SnapshotOptions): Snapshot;
