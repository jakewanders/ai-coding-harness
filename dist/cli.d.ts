export interface CliResult {
    code: number;
    out: string;
}
/** Run the command line; never throws. */
export declare function runCli(argv: string[], env?: NodeJS.ProcessEnv, cwd?: string): CliResult;
