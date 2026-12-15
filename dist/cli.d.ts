#!/usr/bin/env node
export interface CliResult {
    code: number;
    out: string;
}
export interface CliIo {
    out(s: string): void;
    err(s: string): void;
}
/** Run the command line, printing through `io`; resolves to the exit code and never rejects. */
export declare function main(argv: string[], env: NodeJS.ProcessEnv, io: CliIo, cwd?: string): Promise<number>;
/** The command line as one result: what it prints (out, then err) and its exit code. Never throws. */
export declare function runCli(argv: string[], env?: NodeJS.ProcessEnv, cwd?: string): CliResult;
