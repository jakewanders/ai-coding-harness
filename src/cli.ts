import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadConfig } from './config/load.js';
import { vaultRoot } from './store/paths.js';
import { runSyncLoop } from './team/sync.js';

/**
 * The command line. For now only `team sync [--quiet]`: the process every write and the server's timer start in
 * the background to fetch and push the team store (§7.3). The team commands that set a store up come later.
 */

const USAGE = 'usage: harness team sync [--quiet]';

export interface CliResult {
  code: number;
  out: string;
}

/** The team store and whether a team remote is configured, from config when it loads (the env decides otherwise). */
function storeOf(cwd: string, env: NodeJS.ProcessEnv): { root: string; team: boolean } {
  try {
    const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const { config } = loadConfig({ cwd, env, pluginRoot });
    return { root: vaultRoot(env, config.team?.path), team: Boolean(config.team?.remote) };
  } catch {
    return { root: vaultRoot(env), team: false };
  }
}

/** Run the command line; never throws. */
export function runCli(argv: string[], env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): CliResult {
  const [group, command, ...rest] = argv;
  const quiet = rest.includes('--quiet');
  if (group !== 'team' || command !== 'sync' || rest.some((a) => a !== '--quiet')) return { code: 2, out: USAGE };
  const { root, team } = storeOf(cwd, env);
  const r = runSyncLoop(root);
  if (r.ok && r.detail === 'solo') {
    // A configured team remote with no origin here is a store that has not joined, never solo (R34).
    return team
      ? { code: 1, out: quiet ? '' : 'Sync skipped: this machine has not joined the team store yet.' }
      : { code: 0, out: quiet ? '' : 'Sync skipped: no team remote.' };
  }
  if (quiet) return { code: r.ok ? 0 : 1, out: '' };
  return { code: r.ok ? 0 : 1, out: r.ok ? `Synced: ${r.detail}.` : `Sync failed: ${r.detail}` };
}

const entry = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : '';
if (entry === import.meta.url) {
  const r = runCli(process.argv.slice(2));
  if (r.out) (r.code === 0 ? process.stdout : process.stderr).write(`${r.out}\n`);
  process.exitCode = r.code;
}
