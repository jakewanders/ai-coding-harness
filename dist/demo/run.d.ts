/**
 * `harness demo` (§7.6): a scripted two-machine story on a practice team. One temp folder holds a bare team remote
 * and two machines, Ada's and Ben's, each with its own home, config, git identity, team store clone and project
 * checkout. Every step runs the real `harness team` commands and the real `unit` tool, with that machine's
 * environment applied to the process while it runs, and prints one plain sentence. Nothing outside the temp folder
 * is read for identity or written at all. The folder is removed at the end, also when a step fails, unless `keep`.
 */
export interface DemoIo {
    out(s: string): void;
    err(s: string): void;
}
export interface DemoOptions {
    keep: boolean;
    /** Serve the board on Ada's machine at the end (R89: the command line always does; tests may not). */
    serve: boolean;
    /** Open the served board in the browser. */
    open: boolean;
    io: DemoIo;
    /** First port the board tries; the board's default when absent. 0 lets the system pick. */
    port?: number;
    /** How the board is opened; the system's browser opener when absent. Tests replace it. */
    opener?: (url: string) => void;
    /** Stops the story before its next step (Ctrl+C); the run then cleans up and rejects with DemoStopped. */
    signal?: AbortSignal;
}
export interface DemoResult {
    /** The bare team remote. */
    remote: string;
    /** The team store clones: Ada's, then Ben's. */
    machines: string[];
    /** The board's url, when it is serving. */
    url: string | null;
    /** Stop the board and remove the temp folder (unless kept). Safe to call more than once. */
    close(): Promise<void>;
}
/** The story was stopped from outside (Ctrl+C) before it finished. */
export declare class DemoStopped extends Error {
    constructor();
}
/** A step did not do what the story needs. The message is a plain sentence. */
export declare class DemoError extends Error {
    constructor(message: string);
}
/** Run the story. Resolves once it is told (and the board is serving, when `open`); rejects with the step that failed. */
export declare function runDemo(opts: DemoOptions): Promise<DemoResult>;
