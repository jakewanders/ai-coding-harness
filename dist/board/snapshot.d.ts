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
}
export interface Snapshot {
    team: string | null;
    syncedAt: string | null;
    syncError: string | null;
    intervalSeconds: number;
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
    /** Done cards older than this many days are left out (they still count). Default 14. */
    doneDays?: number;
    /** How often the server pulls the team repo. Default `team.poll_seconds`'s default. */
    intervalSeconds?: number;
}
/**
 * The board's snapshot of the whole team store (§7.6): one card per unit with its derived status (§7.4), owner,
 * title and most important signal; per-project counts; and the people who own cards. Reads the local clone only:
 * one `git ls-tree` for the namespaces, then one `git log` and one `git cat-file` per namespace (R26), plus a few
 * local ref reads for sync state. No network, nothing written. Done units older than `doneDays` count but get no card.
 */
export declare function buildSnapshot(storeRoot: string, opts: SnapshotOptions): Snapshot;
