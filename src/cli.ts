#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildSnapshot, type Snapshot } from './board/snapshot.js';
import { openUrl, projectHash, startBoard } from './board/server.js';
import { DEFAULTS } from './config/defaults.js';
import { DemoStopped, runDemo } from './demo/run.js';
import { loadConfig, type LoadedConfig } from './config/load.js';
import { gitRoot } from './git/exec.js';
import { toolNamespace } from './store/namespace.js';
import { canonicalNamespace, vaultRoot } from './store/paths.js';
import { listUnitIds } from './store/unit-store.js';
import { initTeam, joinTeam, teamStatus, type CommandResult } from './team/setup.js';
import { runSyncLoop, scrubDetail } from './team/sync.js';

/**
 * The `harness` command line (§7.3, §7.6): `board`, `demo` and `team init|join|sync|status`. `team sync [--quiet]` is also the process every
 * write and the server's timer start in the background to fetch and push the team store, so its arguments, exit
 * codes and output stay as they are. Exit codes: 0 ok, 1 failure (not joined included), 2 usage error. Arguments
 * are parsed by hand: no dependencies.
 */

const USAGE = [
  'usage: harness team sync [--quiet]',
  '       harness team status',
  '       harness team init <remote>',
  '       harness team join <remote>',
  '       harness board [--port N] [--no-open] [--interval S] [--json] [--project NS | --all]',
  '       harness demo [--keep] [--no-open]',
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

/** The team store, whether a team remote is configured, and the config, when it loads (the env decides otherwise). */
function storeOf(cwd: string, env: NodeJS.ProcessEnv): { root: string; team: boolean; loaded: LoadedConfig | null } {
  try {
    const loaded = loadConfig({ cwd, env, pluginRoot: pluginRoot() });
    const { config } = loaded;
    return { root: vaultRoot(env, config.team?.path), team: Boolean(config.team?.remote), loaded };
  } catch {
    return { root: vaultRoot(env), team: false, loaded: null };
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

/** The default board port (§7.6). */
const DEFAULT_PORT = 4477;

interface BoardArgs { port: number; open: boolean; interval: number | null; json: boolean; project: string | null; all: boolean }

const positiveInt = (v: string | undefined, max: number): number | null =>
  v !== undefined && /^[1-9][0-9]*$/.test(v) && Number(v) <= max ? Number(v) : null;

/** `board` flags, or null for a usage error. */
function parseBoard(args: string[]): BoardArgs | null {
  const out: BoardArgs = { port: DEFAULT_PORT, open: true, interval: null, json: false, project: null, all: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--no-open') out.open = false;
    else if (a === '--json') out.json = true;
    else if (a === '--all') out.all = true;
    else if (a === '--port' || a === '--interval') {
      const n = positiveInt(args[++i], a === '--port' ? 65_535 : 86_400);
      if (n === null) return null;
      if (a === '--port') out.port = n;
      else out.interval = n;
    } else if (a === '--project') {
      const ns = canonicalNamespace(args[++i] ?? '');
      if (ns === null) return null;
      out.project = ns;
    } else return null;
  }
  return out.project !== null && out.all ? null : out;
}

/** One project's part of a snapshot: its counts, its cards and the people who own them. */
function onlyProject(s: Snapshot, ns: string): Snapshot {
  const cards = s.cards.filter((c) => c.project === ns);
  const owners = new Set(cards.flatMap((c) => (c.owner ? [c.owner.email] : [])));
  return { ...s, projects: s.projects.filter((p) => p.ns === ns), cards, people: s.people.filter((p) => owners.has(p.email)) };
}

/** What the board needs from config: the store, how often to pull and when a claim is stale. */
function boardSetup(cwd: string, env: NodeJS.ProcessEnv, args: BoardArgs) {
  const { root, loaded } = storeOf(cwd, env);
  const config = loaded?.config;
  return {
    root,
    loaded,
    intervalSeconds: args.interval ?? config?.team?.poll_seconds ?? DEFAULTS.team!.poll_seconds!,
    staleMinutes: config?.team?.stale_after_minutes ?? DEFAULTS.team!.stale_after_minutes!,
  };
}

/** `board --json`: one snapshot, printed. Reads the local clone only. */
function boardJson(args: BoardArgs, env: NodeJS.ProcessEnv, cwd: string): CommandResult {
  const { root, intervalSeconds, staleMinutes } = boardSetup(cwd, env, args);
  const snapshot = buildSnapshot(root, { now: new Date(), staleMinutes, intervalSeconds });
  return { code: 0, out: [JSON.stringify(args.project ? onlyProject(snapshot, args.project) : snapshot, null, 2)], err: [] };
}

/**
 * The view the board opens on: `--project`, else `--all`'s projects page, else the board of the repo the command
 * runs in when the store has units for it, else the projects page.
 */
function boardHash(args: BoardArgs, root: string, loaded: LoadedConfig | null, env: NodeJS.ProcessEnv, cwd: string): string {
  if (args.project) return projectHash(args.project);
  if (args.all || !gitRoot(cwd)) return '#/';
  try {
    const ns = toolNamespace({ cwd, env, ...(loaded ? { config: loaded } : {}) });
    return listUnitIds(root, ns).length > 0 ? projectHash(ns) : '#/';
  } catch {
    return '#/';
  }
}

/** The signals that stop a served board or the demo: Ctrl+C, a kill, and the terminal closing. */
const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

/** `board`: serve until stopped (SIGINT, SIGTERM or SIGHUP). Resolves to the exit code. */
async function serveBoard(args: BoardArgs, env: NodeJS.ProcessEnv, io: CliIo, cwd: string): Promise<number> {
  const { root, loaded, intervalSeconds, staleMinutes } = boardSetup(cwd, env, args);
  let board;
  try {
    board = await startBoard({ storeRoot: root, boardDir: path.join(pluginRoot(), 'board'), port: args.port, intervalSeconds, staleMinutes });
  } catch (e) {
    io.err(`harness: ${scrubDetail((e as Error).message)}`);
    return 1;
  }
  const url = `${board.url}${boardHash(args, root, loaded, env, cwd)}`;
  if (!fs.existsSync(path.join(root, '.git'))) io.err('No team store on this machine yet, so the board is empty. Join one with harness team join <remote>.');
  io.out(`Serving the board at ${url}`);
  io.out('Press Ctrl+C to stop it.');
  if (args.open) openUrl(url);
  return new Promise((resolve) => {
    const stop = (): void => {
      for (const sig of STOP_SIGNALS) process.off(sig, stop);
      void board.close().then(() => resolve(0));
    };
    // SIGHUP too: closing the terminal must stop the board and kill a hung fetch's git group, not orphan it.
    for (const sig of STOP_SIGNALS) process.once(sig, stop);
  });
}

interface DemoArgs { keep: boolean; open: boolean }

/** `demo` flags, or null for a usage error. */
function parseDemo(args: string[]): DemoArgs | null {
  const out: DemoArgs = { keep: false, open: true };
  for (const a of args) {
    if (a === '--keep') out.keep = true;
    else if (a === '--no-open') out.open = false;
    else return null;
  }
  return out;
}

/**
 * `demo`: tell the two-machine story, then serve the board on Ada's machine until stopped; `--no-open` only skips
 * the browser, as for `board` (R89). The temp folder goes when the demo ends, unless --keep. Ctrl+C (and a closing
 * terminal) is handled from the start: mid-story it stops at the next step, cleans up and exits 130. A failed step prints one sentence, never a
 * stack.
 */
async function demo(args: DemoArgs, io: CliIo): Promise<number> {
  const stopper = new AbortController();
  let wake = (): void => {};
  const stop = (): void => {
    stopper.abort();
    wake();
  };
  for (const sig of STOP_SIGNALS) process.on(sig, stop);
  try {
    let run;
    try {
      run = await runDemo({ keep: args.keep, serve: true, open: args.open, io, signal: stopper.signal });
    } catch (e) {
      if (e instanceof DemoStopped || stopper.signal.aborted) {
        io.err(new DemoStopped().message);
        return 130;
      }
      io.err(`The demo stopped: ${scrubDetail((e as Error).message)}`);
      return 1;
    }
    if (!stopper.signal.aborted) {
      io.out('Press Ctrl+C to stop the board.');
      await new Promise<void>((resolve) => {
        wake = resolve;
        if (stopper.signal.aborted) resolve();
      });
    }
    try {
      await run.close();
      return 0;
    } catch (e) {
      io.err(`The demo could not clean up: ${scrubDetail((e as Error).message)}`);
      return 1;
    }
  } finally {
    for (const sig of STOP_SIGNALS) process.off(sig, stop);
  }
}

/** Run one command; never throws. A `board` that serves or a `demo` comes back as its arguments, for main to run. */
function dispatch(argv: string[], env: NodeJS.ProcessEnv, cwd: string): CommandResult | { serve: BoardArgs } | { demo: DemoArgs } {
  const [group, command, ...rest] = argv;
  if (group === 'demo') {
    const args = parseDemo(argv.slice(1));
    return args ? { demo: args } : usage();
  }
  if (group === 'board') {
    const args = parseBoard(argv.slice(1));
    if (!args) return usage();
    try {
      return args.json ? boardJson(args, env, cwd) : { serve: args };
    } catch (e) {
      return { code: 1, out: [], err: [`harness: ${scrubDetail((e as Error).message)}`] };
    }
  }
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
  if ('serve' in r) return serveBoard(r.serve, env, io, cwd);
  if ('demo' in r) return demo(r.demo, io);
  for (const line of r.out) io.out(line);
  for (const line of r.err) io.err(line);
  return r.code;
}

/** The command line as one result: what it prints (out, then err) and its exit code. Never throws. */
export function runCli(argv: string[], env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): CliResult {
  const r = dispatch(argv, env, cwd);
  if ('serve' in r) return { code: 1, out: 'harness board serves until stopped, so it runs only from the command line. Use --json for one snapshot.' };
  if ('demo' in r) return { code: 1, out: 'harness demo runs only from the command line.' };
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
