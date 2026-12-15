#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadConfig } from './config/load.js';
import { vaultRoot } from './store/paths.js';
import { initTeam, joinTeam, teamStatus, type CommandResult } from './team/setup.js';
import { runSyncLoop, scrubDetail } from './team/sync.js';

/**
 * The `harness` command line (§7.3): `team init|join|sync|status`. `team sync [--quiet]` is also the process every
 * write and the server's timer start in the background to fetch and push the team store, so its arguments, exit
 * codes and output stay as they are. Exit codes: 0 ok, 1 failure (not joined included), 2 usage error. Arguments
 * are parsed by hand: no dependencies.
 */

const USAGE = [
  'usage: harness team sync [--quiet]',
  '       harness team status',
  '       harness team init <remote>',
  '       harness team join <remote>',
].join('\n');

export interface CliResult {
  code: number;
  out: string;
}

export interface CliIo {
  out(s: string): void;
  err(s: string): void;
}

const pluginRoot = (): string => path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The team store and whether a team remote is configured, from config when it loads (the env decides otherwise). */
function storeOf(cwd: string, env: NodeJS.ProcessEnv): { root: string; team: boolean } {
  try {
    const { config } = loadConfig({ cwd, env, pluginRoot: pluginRoot() });
    return { root: vaultRoot(env, config.team?.path), team: Boolean(config.team?.remote) };
  } catch {
    return { root: vaultRoot(env), team: false };
  }
}

function sync(quiet: boolean, env: NodeJS.ProcessEnv, cwd: string): CommandResult {
  const say = (code: number, text: string): CommandResult =>
    quiet || !text ? { code, out: [], err: [] } : code === 0 ? { code, out: [text], err: [] } : { code, out: [], err: [text] };
  const { root, team } = storeOf(cwd, env);
  const r = runSyncLoop(root);
  if (r.ok && r.detail === 'solo') {
    // A configured team remote with no origin here is a store that has not joined, never solo (R34).
    return team ? say(1, 'Sync skipped: this machine has not joined the team store yet.') : say(0, 'Sync skipped: no team remote.');
  }
  return r.ok ? say(0, `Synced: ${r.detail}.`) : say(1, `Sync failed: ${r.detail}`);
}

const usage = (): CommandResult => ({ code: 2, out: [], err: [USAGE] });

/** Run one command; never throws. */
function dispatch(argv: string[], env: NodeJS.ProcessEnv, cwd: string): CommandResult {
  const [group, command, ...rest] = argv;
  if (group !== 'team') return usage();
  try {
    const setup = { env, cwd, pluginRoot: pluginRoot() };
    switch (command) {
      case 'sync':
        return rest.every((a) => a === '--quiet') ? sync(rest.length > 0, env, cwd) : usage();
      case 'status':
        return rest.length === 0 ? teamStatus({ ...setup, now: new Date() }) : usage();
      case 'init':
      case 'join': {
        const [remote, ...extra] = rest;
        if (!remote || remote.startsWith('-') || extra.length > 0) return usage();
        return command === 'init' ? initTeam(remote, setup) : joinTeam(remote, setup);
      }
      default:
        return usage();
    }
  } catch (e) {
    return { code: 1, out: [], err: [`harness: ${scrubDetail((e as Error).message)}`] };
  }
}

/** Run the command line, printing through `io`; resolves to the exit code and never rejects. */
export async function main(argv: string[], env: NodeJS.ProcessEnv, io: CliIo, cwd: string = process.cwd()): Promise<number> {
  const r = dispatch(argv, env, cwd);
  for (const line of r.out) io.out(line);
  for (const line of r.err) io.err(line);
  return r.code;
}

/** The command line as one result: what it prints (out, then err) and its exit code. Never throws. */
export function runCli(argv: string[], env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): CliResult {
  const r = dispatch(argv, env, cwd);
  return { code: r.code, out: [...r.out, ...r.err].join('\n') };
}

/** This file's url when node runs it directly, through the npm bin link (a symlink) too. */
function entryUrl(): string {
  const arg = process.argv[1];
  if (!arg) return '';
  try {
    return pathToFileURL(fs.realpathSync(arg)).href;
  } catch {
    return pathToFileURL(path.resolve(arg)).href;
  }
}

const entry = entryUrl();
if (entry === import.meta.url) {
  void main(process.argv.slice(2), process.env, {
    out: (s) => process.stdout.write(`${s}\n`),
    err: (s) => process.stderr.write(`${s}\n`),
  }).then((code) => {
    process.exitCode = code;
  });
}
