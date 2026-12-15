import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, userConfigPath, type LoadedConfig } from '../config/load.js';
import { setConfigKeys } from '../config/write.js';
import { git, gitRoot } from '../git/exec.js';
import { TEAM_FILE, enclosingWorkTree, ensureStore } from '../store/log.js';
import { defaultHome, expandHome, homeRelative, vaultRoot } from '../store/paths.js';
import { storeBranch, storeEnv, storeProblem } from '../store/repo.js';
import { staleMinutesOf } from './claims.js';
import { IdentityError, resolveActor, type Actor } from './identity.js';
import { validateIncoming } from './incoming.js';
import { teamSummary } from './summary.js';
import { NET_TIMEOUT_MS, fetchThrottled, netGit, pendingCount, pushWithRetry, runSyncLoop, scrubDetail, syncRefusal } from './sync.js';
import { loadTeamView } from './view.js';
import { hasOrigin } from './wiring.js';

/**
 * `harness team init|join|status` (§7.3). Init makes (or adopts) a local store and pushes it to an empty remote;
 * join clones a remote's store into team.path. Both check the store the way sync checks incoming history (R73)
 * before anything lands in team.path, then record team.remote and team.path in the user config. Every message is a
 * plain sentence naming the fix; every url shown has its credentials stripped.
 */

export interface CommandResult {
  code: number;
  out: string[];
  err: string[];
}

/** A clone may take longer than one network call: a store holds many small files. */
const CLONE_TIMEOUT_MS = 120_000;

const ok = (...out: string[]): CommandResult => ({ code: 0, out, err: [] });
const fail = (...err: string[]): CommandResult => ({ code: 1, out: [], err });

/** A url safe to print: no credentials, no control characters. */
export const shownUrl = (url: string): string => scrubDetail(url);

interface Setup {
  env: NodeJS.ProcessEnv;
  cwd: string;
  pluginRoot: string;
}

/**
 * The remote as git should store it: urls and scp-like `host:path` as given, local paths made absolute (a relative
 * path in remote.origin.url would resolve against the store, not where the command ran).
 */
export function normalizeRemote(remote: string, cwd: string, home: string): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(remote)) return remote;
  const local = path.resolve(cwd, expandHome(remote, home));
  if (/^[^/]*:/.test(remote) && !fs.existsSync(local)) return remote;
  return local;
}

/** Everything both commands need before touching anything: who acts, the config, the store path and the remote. */
function prepare(remote: string, s: Setup): { actor: Actor; config: LoadedConfig; root: string; url: string; configFile: string } | CommandResult {
  let actor: Actor;
  try {
    actor = resolveActor(s.cwd, s.env);
  } catch (e) {
    if (e instanceof IdentityError) return fail(e.message);
    throw e;
  }
  const config = loadConfig({ cwd: s.cwd, env: s.env, pluginRoot: s.pluginRoot });
  const configFile = userConfigPath(s.env);
  const broken = config.layers.find((l) => l.name === 'user' && !l.ok);
  if (broken?.error) return fail(`Fix your config file ${configFile} first (${broken.error.message}), then run this again.`);
  const root = path.resolve(vaultRoot(s.env, config.config.team?.path));
  const url = normalizeRemote(remote, s.cwd, defaultHome(s.env));
  return { actor, config, root, url, configFile };
}

type Local =
  | { kind: 'absent' }
  | { kind: 'empty' }
  | { kind: 'solo' }
  | { kind: 'linked'; origin: string }
  | { kind: 'other'; why: string };

/** What sits at the store path now. */
function localState(root: string): Local {
  const st = fs.lstatSync(root, { throwIfNoEntry: false });
  if (!st) return { kind: 'absent' };
  if (!st.isDirectory()) return { kind: 'other', why: 'it is not a folder' };
  if (fs.readdirSync(root).length === 0) return { kind: 'empty' };
  if (storeProblem(root) !== null) return { kind: 'other', why: 'it is not empty and is not a team store' };
  const top = git(['rev-parse', '--show-toplevel'], root, storeEnv());
  if (!top.ok || fs.realpathSync(top.stdout) !== fs.realpathSync(root)) return { kind: 'other', why: 'it is not a team store' };
  const origin = git(['config', '--get', 'remote.origin.url'], root, storeEnv());
  if (!origin.ok || !origin.stdout) return { kind: 'solo' };
  return { kind: 'linked', origin: origin.stdout };
}

const sameRemote = (origin: string, url: string, root: string, home: string): boolean =>
  normalizeRemote(origin, root, home) === url;

type Probe = { ok: true; branches: string[]; branch: string | null } | { ok: false; detail: string };

/** The remote's branches and the one the store lives on (main, else the remote's HEAD, else its only branch). */
function probeRemote(url: string): Probe {
  const r = netGit(os.tmpdir(), ['ls-remote', '--symref', '--', url], NET_TIMEOUT_MS);
  if (!r.ok) return { ok: false, detail: scrubDetail(r.stderr || 'no output') };
  const branches: string[] = [];
  let head: string | null = null;
  for (const line of r.stdout.split('\n')) {
    const [left, ref] = line.split('\t');
    if (!left || !ref) continue;
    if (left.startsWith('ref: ') && ref === 'HEAD') head = left.slice('ref: '.length);
    else if (ref.startsWith('refs/heads/')) branches.push(ref.slice('refs/heads/'.length));
  }
  const headBranch = head?.startsWith('refs/heads/') ? head.slice('refs/heads/'.length) : null;
  const branch = branches.includes('main') ? 'main'
    : headBranch && branches.includes(headBranch) ? headBranch
    : branches.length === 1 ? branches[0]! : null;
  return { ok: true, branches, branch };
}

/** Whether the remote's `branch` has harness-team.yaml at the top: fetched into a scratch repository, then removed. */
function remoteHasStore(url: string, branch: string): { ok: true; store: boolean } | { ok: false; detail: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-probe-'));
  try {
    const init = git(['init', '-q', '--bare'], dir, storeEnv());
    if (!init.ok) return { ok: false, detail: scrubDetail(init.stderr) };
    const f = netGit(dir, ['fetch', '-q', '--no-tags', '--', url, `+refs/heads/${branch}:refs/probe`], CLONE_TIMEOUT_MS);
    if (!f.ok) return { ok: false, detail: scrubDetail(f.stderr || 'no output') };
    return { ok: true, store: git(['cat-file', '-e', `refs/probe:${TEAM_FILE}`], dir, storeEnv()).ok };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Record team.remote and team.path in the user config. */
function recordConfig(configFile: string, url: string, root: string, env: NodeJS.ProcessEnv): string | null {
  try {
    setConfigKeys(configFile, [[['team', 'remote'], url], [['team', 'path'], homeRelative(root, defaultHome(env))]]);
    return null;
  } catch (e) {
    return `Could not record the team in ${configFile}: ${scrubDetail((e as Error).message)}`;
  }
}

/** The store is already linked to this remote: sync it once and make sure the config says so. */
function alreadyLinked(root: string, url: string, configFile: string, env: NodeJS.ProcessEnv): CommandResult {
  const problem = recordConfig(configFile, url, root, env);
  if (problem) return fail(problem);
  const sync = runSyncLoop(root);
  if (!sync.ok) return fail(`This machine already uses the team store at ${shownUrl(url)}, but sync failed: ${sync.detail}`);
  return ok(`This machine already uses the team store at ${shownUrl(url)} (stored in ${root}). Synced: ${sync.detail}.`);
}

/** `team init <remote>`: create (or adopt a solo) store at team.path and push it to an empty remote. */
export function initTeam(remote: string, s: Setup): CommandResult {
  const p = prepare(remote, s);
  if ('code' in p) return p;
  const { root, url, configFile } = p;
  const home = defaultHome(s.env);
  const shown = shownUrl(url);
  const local = localState(root);
  if (local.kind === 'linked') {
    if (sameRemote(local.origin, url, root, home)) return alreadyLinked(root, url, configFile, s.env);
    return fail(`${root} is already linked to the team store at ${shownUrl(local.origin)}. Move it aside, or set team.path to another folder, then run this again.`);
  }
  if (local.kind === 'other') return fail(`Cannot create the team store at ${root}: ${local.why}. Move it aside, or set team.path to another folder, then run this again.`);

  const probe = probeRemote(url);
  if (!probe.ok) return fail(`Could not reach ${shown}: ${probe.detail}`);
  if (probe.branches.length > 0) {
    if (!probe.branch) return fail(`${shown} is not empty and is not a team store. Pick an empty repository for the team store.`);
    const has = remoteHasStore(url, probe.branch);
    if (!has.ok) return fail(`Could not read ${shown}: ${has.detail}`);
    if (has.store) return fail(`${shown} already has a team store. Run \`harness team join ${shown}\` to use it.`);
    return fail(`${shown} is not empty and is not a team store (it has no ${TEAM_FILE}). Pick an empty repository for the team store.`);
  }

  const created = local.kind !== 'solo';
  try {
    ensureStore(root);
  } catch (e) {
    return fail(`Could not create the team store: ${scrubDetail((e as Error).message)}`);
  }
  const branch = storeBranch(root);
  const verdict = validateIncoming(root, null, `refs/heads/${branch}`);
  if (!verdict.ok) {
    return fail(`Teammates' sync would refuse the store at ${root}, so it was not pushed: ${verdict.detail.replace(/ Nothing was applied;.*$/, '')}.`);
  }
  const add = git(['remote', 'add', 'origin', url], root, storeEnv());
  if (!add.ok) return fail(`Could not link ${root} to ${shown}: ${scrubDetail(add.stderr)}`);
  const push = pushWithRetry(root);
  if (!push.ok || !push.pushed) {
    git(['remote', 'remove', 'origin'], root, storeEnv());
    return fail(`Could not push the team store to ${shown}: ${push.detail}. Nothing changed on the remote; the store at ${root} stays local. Run this again once ${shown} can be reached.`);
  }
  const sync = runSyncLoop(root);
  const problem = recordConfig(configFile, url, root, s.env);
  if (problem) return fail(problem);
  if (!sync.ok) return fail(`Pushed the team store to ${shown}, but the check after the push failed: ${sync.detail}`);
  return ok(
    created
      ? `Created the team store at ${shown} (stored in ${root}). Teammates join it with \`harness team join ${shown}\`.`
      : `Pushed the store at ${root} to ${shown}. Teammates join it with \`harness team join ${shown}\`.`,
  );
}

/** `team join <remote>`: clone the remote's store into team.path, check it like sync would, then sync once. */
export function joinTeam(remote: string, s: Setup): CommandResult {
  const p = prepare(remote, s);
  if ('code' in p) return p;
  const { root, url, configFile } = p;
  const home = defaultHome(s.env);
  const shown = shownUrl(url);
  const local = localState(root);
  if (local.kind === 'linked' && sameRemote(local.origin, url, root, home)) return alreadyLinked(root, url, configFile, s.env);
  if (local.kind === 'linked') {
    return fail(`${root} already holds the team store of ${shownUrl(local.origin)}. Move it aside, or set team.path to another folder, then run this again.`);
  }
  if (local.kind === 'solo' || local.kind === 'other') {
    const what = local.kind === 'solo' ? 'it holds a team store that has never synced' : local.why;
    return fail(
      `Cannot join: ${root} is not empty (${what}). Move it aside and run this again, ` +
        `or run \`harness team init ${shown}\` to push the store there to the team remote instead.`,
    );
  }
  const parent = path.dirname(root);
  const inside = enclosingWorkTree(root);
  if (inside) return fail(`Cannot join: ${root} is inside the git repository at ${inside}. Set team.path to a folder outside any repository, then run this again.`);

  const probe = probeRemote(url);
  if (!probe.ok) return fail(`Could not reach ${shown}: ${probe.detail}`);
  if (probe.branches.length === 0) return fail(`${shown} has no team store yet. Run \`harness team init ${shown}\` to create one there.`);
  if (!probe.branch) return fail(`${shown} has no main branch, so it is not a team store.`);

  fs.mkdirSync(parent, { recursive: true });
  const tmp = path.join(parent, `.${path.basename(root)}.joining-${process.pid}`);
  fs.rmSync(tmp, { recursive: true, force: true });
  try {
    const clone = netGit(parent, ['clone', '-q', '--no-checkout', '--branch', probe.branch, '--', url, tmp], CLONE_TIMEOUT_MS);
    if (!clone.ok) return fail(`Could not clone ${shown}: ${scrubDetail(clone.stderr || 'no output')}`);
    const up = `refs/remotes/origin/${probe.branch}`;
    if (!git(['cat-file', '-e', `${up}:${TEAM_FILE}`], tmp, storeEnv()).ok) {
      return fail(`${shown} is not a team store (it has no ${TEAM_FILE}). Check the url, or run \`harness team init\` with an empty repository.`);
    }
    const verdict = validateIncoming(tmp, null, up);
    if (!verdict.ok) return fail(`Cannot join ${shown}: ${verdict.detail.replace(/ Nothing was applied;.*$/, '')}. Ask whoever pushed it to remove it from the team remote.`);
    const checkout = git(['reset', '-q', '--hard', up], tmp, storeEnv());
    if (!checkout.ok) return fail(`Could not check out the team store: ${scrubDetail(checkout.stderr)}`);
    if (fs.existsSync(root)) fs.rmdirSync(root); // empty, checked above
    fs.renameSync(tmp, root);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  const problem = recordConfig(configFile, url, root, s.env);
  if (problem) return fail(problem);
  const sync = runSyncLoop(root);
  if (!sync.ok) return fail(`Joined the team store at ${shown} (stored in ${root}), but the first sync failed: ${sync.detail}`);
  return ok(`Joined the team store at ${shown} (stored in ${root}).`);
}

/** `team status`: where the store is, how it syncs, and the SessionStart summary for the current repo. */
export function teamStatus(s: Setup & { now: Date }): CommandResult {
  const config = loadConfig({ cwd: s.cwd, env: s.env, pluginRoot: s.pluginRoot });
  const teamConfig = config.config.team;
  const root = vaultRoot(s.env, teamConfig?.path);
  const joined = hasOrigin(root);
  const hasStore = fs.existsSync(path.join(root, '.git'));
  const notJoined = Boolean(teamConfig?.remote) && !joined;
  if (joined) fetchThrottled(root);

  const lines: string[] = [];
  if (joined) {
    const origin = git(['config', '--get', 'remote.origin.url'], root, storeEnv()).stdout;
    lines.push(`Team store: ${root}, synced with ${shownUrl(origin)}.`);
  } else if (hasStore) {
    lines.push(`Team store: ${root}, local only (no team remote).`);
  } else {
    lines.push(`No team store yet at ${root}.`);
  }

  let actor: Actor | null = null;
  try {
    actor = resolveActor(s.cwd, s.env);
  } catch {
    actor = null;
  }
  let view = null;
  if (actor && hasStore && gitRoot(s.cwd) !== null) {
    try {
      view = loadTeamView({ cwd: s.cwd, env: s.env, config, actor, vault: root }, { files: false });
    } catch {
      view = null;
    }
  }
  const summary = teamSummary({
    view,
    actor,
    now: s.now,
    staleMinutes: staleMinutesOf(config.config),
    unsynced: joined ? pendingCount(root) : 0,
    notJoined,
    syncProblem: joined ? syncRefusal(root) : null,
  });
  if (summary) lines.push(summary);
  else if (hasStore) lines.push('Nothing waits on you.');
  if (notJoined) {
    const shown = shownUrl(teamConfig!.remote!);
    return { code: 1, out: lines, err: [`Run \`harness team join ${shown}\` to join it.`] };
  }
  if (!joined && !hasStore) lines.push('Run `harness team init <remote>` to create a team store, or `harness team join <remote>` to join one.');
  return ok(...lines);
}
