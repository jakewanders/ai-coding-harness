import type { Card, Snapshot } from './snapshot.js';
/** One event in plain words, for the card's side panel (§7.6). */
export interface TimelineLine {
    at: string;
    who: string;
    text: string;
}
/** What `GET /api/unit/<ns>/<id>` returns. */
export interface UnitDetail {
    /** The unit's card from the snapshot; null for a done unit too old to have one. */
    card: Card | null;
    /** The replayed `history.note` lines, oldest first. */
    history: string[];
    /** Every event, newest first. */
    timeline: TimelineLine[];
}
/**
 * One unit's side panel: its card from `snapshot`, its replayed history lines and every event in plain words,
 * newest first. Null when ns or id breaks the store's rules (R46, R57; checked before any path is built), or the
 * unit has nothing to replay. Reads the local clone only, with one `git log` and one `git cat-file`.
 */
export declare function unitDetail(storeRoot: string, ns: string, id: string, snapshot: Snapshot): UnitDetail | null;
