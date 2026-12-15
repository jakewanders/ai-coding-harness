import type { AddressInfo } from 'node:net';
import { type FetchResult } from '../team/sync.js';
/**
 * The board's local server (§7.6): `node:http` on 127.0.0.1, read-only, serving the three page files, the snapshot,
 * a refresh and one unit's timeline. A pull timer keeps the team store fresh. The network is only ever touched by
 * a git child process (fetchNow), so the event loop always answers; concurrent refreshes share one pull.
 *
 * A localhost server is still reachable from any page the browser opens, so: a Host other than this server's own
 * is refused (DNS rebinding), the one POST needs a custom header and a same-origin Origin (drive-by requests),
 * there are no CORS headers, and every response carries a strict CSP.
 */
export interface BoardOptions {
    storeRoot: string;
    /** The folder holding index.html, board.css and board.js. */
    boardDir: string;
    /** First port tried; the next 20 are tried after it. 0 lets the system pick. */
    port: number;
    /** How often the team store is pulled. */
    intervalSeconds: number;
    staleMinutes: number;
    /** Done cards older than this many days get no card. */
    doneDays?: number;
    /** How a pull fetches; the default is fetchNow on the store. Tests replace it. */
    fetch?: (signal: AbortSignal) => Promise<FetchResult>;
    /** Kill a fetch after this long. Default 10 s. */
    fetchTimeoutMs?: number;
}
export interface BoardServer {
    url: string;
    address: AddressInfo;
    /** How many times the snapshot was built (it is cached by store state). */
    builds(): number;
    close(): Promise<void>;
}
/** The hash a board opens on: one project's board, else the projects page. Each segment is url-encoded. */
export declare function projectHash(ns: string | null): string;
/** The program that opens a url in the default browser, with the url as its one argument (no shell). */
export declare function openerCommand(platform: NodeJS.Platform | string, url: string): {
    command: string;
    args: string[];
};
/** Open `url` in the default browser, detached; a missing opener is not an error. */
export declare function openUrl(url: string, platform?: NodeJS.Platform): void;
/** Start the board server on the first free port from `port` to `port + 20`, bound to 127.0.0.1 only. */
export declare function startBoard(opts: BoardOptions): Promise<BoardServer>;
