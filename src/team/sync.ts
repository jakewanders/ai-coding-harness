import { spawn, spawnSync, type SpawnSyncOptions } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from '../git/exec.js';
import { TEAM_FILE, writeLockFile } from '../store/log.js';
import { LockTimeoutError, lockHeld, withLock } from '../store/lock.js';
import { STORE_BOT, rebaseMarkerFile, rebaseState, repairStore, resetStagedAdds, storeBranch, storeEnv } from '../store/repo.js';
import { validateIncoming } from './incoming.js';

/**
 * Sync of the team store with its remote (§7.3). Fetch runs with no lock; the incoming range is checked (R73) and
 * then fast-forwarded or rebased under the write lock, which is never held across a network call. Push never
 * forces. A store with no remote is solo: sync reports itself skipped.
 */

const REMOTE = 'origin';
/** One fetch per machine per this long. */
export const FETCH_THROTTLE_MS = 15_000;
/** Every network git call is killed after this long. */
export const NET_TIMEOUT_MS = 10_000;
/** A rejected push is rebased and retried this many times. */
export const PUSH_RETRIES = 3;
/** How long a waiter takes the write lock to be busy before giving up. */
const WRITE_LOCK_WAIT_MS = 10_000;
/** The board's merge waits this long at most for the write lock, on its event loop; then it merges on the next pull. */
export const BOARD_LOCK_WAIT_MS = 250;
/** The longest one push pass may take: each try is a push, a fetch and an integration that waits for the write lock. */
const PUSH_PASS_MS = (PUSH_RETRIES + 1) * (2 * NET_TIMEOUT_MS + WRITE_LOCK_WAIT_MS);
/** The push lock is stale only well past the longest legal pass (a dead holder is broken at once). */
export const PUSH_LOCK_STALE_MS = 2 * PUSH_PASS_MS;
/** A foreground push waits this long for a running one, then reports its commits pending (R77). */
const PUSH_LOCK_WAIT_MS = NET_TIMEOUT_MS + 5_000;
/** At most this many pushes per push-lock hold, so a waiting foreground push gets its turn (R77). */
const PUSHES_PER_HOLD = 3;
/** Attached gc gets its own lock: a long repack never holds (or risks breaking) the write lock. */
const GC_LOCK_STALE_MS = 30 * 60_000;

export const pushLockFile = (root: string): string => path.join(root, '.git', 'harness-push.lock');
export const dirtyFile = (root: string): string => path.join(root, '.git', 'harness-push.dirty');
export const fetchStampFile = (root: string): string => path.join(root, '.git', 'harness-fetch.stamp');
/** When this machine last fetched and integrated the team remote successfully (the board's "synced"). */
export const pullStampFile = (root: string): string => path.join(root, '.git', 'harness-pull.stamp');
const gcLockFile = (root: string): string => path.join(root, '.git', 'harness-gc.lock');

export interface FetchResult {
  fetched: boolean;
  ok: boolean;
  detail: string;
  /** fetchNow only: fetched, but the write lock was busy, so the merge waits for the next pull (not an error). */
  deferred?: boolean;
}
export interface PushResult { ok: boolean; pushed: boolean; detail: string }

const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu;

/** A query, fragment or matrix parameter whose name says it holds a credential (token=, api_key=, sig=, ...). */
const SECRET_PARAM = /([?&#;][^\s=&#;?'"]*(?:token|key|sig|secret|passw|auth|credential)[^\s=&#;?'"]*=)[^\s&#;'"]*/gi;
/** `user:pass@` with no scheme in front (an scp-like remote, or a url git printed without its scheme). */
const BARE_USERINFO = /(^|[\s'"(<[,=])[^\s/@:'"]+:[^\s/@'"]+@/g;

/**
 * A detail safe to show: no credentials in urls (userinfo, with or without a scheme, and credential-named query,
 * fragment or matrix parameters), no control characters, one line, capped.
 */
export function scrubDetail(text: string): string {
  const out = text
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]*@/gi, '$1')
    .replace(BARE_USERINFO, '$1')
    .replace(SECRET_PARAM, '$1***')
    .replace(UNSAFE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return out.length > 500 ? `${out.slice(0, 499)}…` : out;
}

type StoreCheck = { ok: true; solo: boolean } | { ok: false; detail: string };

/**
 * Sync works only on a team store: the top of its own git repository, with harness-team.yaml in it. A mis-set
 * HARNESS_VAULT pointing into a project checkout is refused, so sync can never push a project repo.
 */
function checkStore(root: string): StoreCheck {
  let real: string;
  try {
    real = fs.realpathSync(root);
  } catch {
    return { ok: false, detail: scrubDetail(`refused: ${root} does not exist`) };
  }
  const top = git(['rev-parse', '--show-toplevel'], real, storeEnv());
  let topReal: string | null = null;
  try {
    topReal = top.ok && top.stdout ? fs.realpathSync(top.stdout) : null;
  } catch {
    topReal = null;
  }
  if (topReal !== real) return { ok: false, detail: scrubDetail(`refused: ${root} is not a team store (not the top of its own git repository)`) };
  if (!fs.lstatSync(path.join(real, TEAM_FILE), { throwIfNoEntry: false })?.isFile()) {
    return { ok: false, detail: scrubDetail(`refused: ${root} is not a team store (it has no ${TEAM_FILE})`) };
  }
  const url = git(['config', '--get', `remote.${REMOTE}.url`], real, storeEnv());
  return { ok: true, solo: !(url.ok && url.stdout) };
}

export interface NetResult { ok: boolean; stdout: string; stderr: string; timedOut: boolean }

/**
 * Run a network git command with a hard timeout and no prompt. Output goes to files, not pipes, and git runs in
 * its own process group, so a hung transport (or a grandchild holding the output open) is killed with it instead
 * of keeping the caller waiting.
 */
export function netGit(root: string, args: string[], timeoutMs: number): NetResult {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-net-'));
  const outFile = path.join(dir, 'out');
  const errFile = path.join(dir, 'err');
  const out = fs.openSync(outFile, 'w');
  const err = fs.openSync(errFile, 'w');
  try {
    // `detached` works for spawnSync (its own process group) but is missing from its option type.
    const options: SpawnSyncOptions & { detached: boolean } = {
      cwd: root,
      stdio: ['ignore', out, err],
      detached: true,
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
      env: { ...process.env, ...storeEnv(), GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GCM_INTERACTIVE: 'never' },
    };
    const r = spawnSync('git', args, options);
    const timedOut = (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT';
    if (r.pid) {
      try {
        process.kill(-r.pid, 'SIGKILL'); // whatever git left running in its group
      } catch {
        // the group is gone
      }
    }
    const read = (f: string): string => {
      try {
        return fs.readFileSync(f, 'utf8').trim();
      } catch {
        return '';
      }
    };
    const stderr = timedOut ? `timed out after ${Math.round(timeoutMs / 1000)} s` : r.error ? r.error.message : read(errFile);
    return { ok: !r.error && r.status === 0, stdout: read(outFile), stderr, timedOut };
  } finally {
    fs.closeSync(out);
    fs.closeSync(err);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function revParse(root: string, ref: string): string | null {
  const r = git(['rev-parse', '--verify', '-q', `${ref}^{commit}`], root, storeEnv());
  return r.ok && r.stdout ? r.stdout : null;
}

function isAncestor(root: string, a: string, b: string): boolean {
  return git(['merge-base', '--is-ancestor', a, b], root, storeEnv()).ok;
}

/**
 * The last upstream this store accepted. Fetch never moves it: it lands in incomingRef, and only an accepted
 * integration (or our own push) moves this one. So a refused upstream stays refused, and a rewrite is detected
 * against what the remote had when we last agreed with it (R75).
 */
const upstreamRef = (branch: string): string => `refs/remotes/${REMOTE}/${branch}`;
const INCOMING = 'refs/harness/incoming';
const incomingRef = (branch: string): string => `${INCOMING}/${branch}`;

// `--refmap=` stops git from also moving the remote-tracking refs on its own.
const FETCH_ARGS = ['fetch', '-q', '--no-tags', '--prune', '--refmap=', REMOTE, `+refs/heads/*:${INCOMING}/*`];

const fetchDetail = (r: NetResult): { ok: boolean; detail: string } =>
  r.ok ? { ok: true, detail: 'fetched' } : { ok: false, detail: scrubDetail(`fetch failed: ${r.stderr || 'no output'}`) };

function fetchRemote(root: string, timeoutMs: number): { ok: boolean; detail: string } {
  return fetchDetail(netGit(root, FETCH_ARGS, timeoutMs));
}

/** The refusal of an upstream that no longer holds what this store last accepted from it (R75). */
function rewrittenDetail(branch: string, accepted: string): string {
  return `refused: the team repo's history was rewritten upstream (its ${branch} no longer contains ${accepted.slice(0, 12)}). ` +
    'Nothing was applied and local commits are kept. To recover, whoever rewrote it restores the old history, or everyone joins the team again';
}

/**
 * Bring the fetched upstream into the store's branch, under the write lock: undo a rebase a killed process left,
 * unstage leftovers, check the incoming range (R73), then fast-forward, or rebase the local commits onto it.
 * Never makes a merge commit: readers see only files a commit adds against its first parent.
 */
function integrate(root: string, waitMs = WRITE_LOCK_WAIT_MS): { ok: boolean; detail: string; busy?: boolean } {
  try {
    return withLock(writeLockFile(root), () => {
      repairStore(root);
      resetStagedAdds(root);
      const branch = storeBranch(root);
      const up = revParse(root, incomingRef(branch));
      const accepted = revParse(root, upstreamRef(branch));
      if (accepted && (!up || !isAncestor(root, accepted, up))) {
        return { ok: false, detail: rewrittenDetail(branch, accepted) };
      }
      if (!up) return { ok: true, detail: 'the team remote has no commits yet' };
      const accept = (): void => void git(['update-ref', upstreamRef(branch), up], root, storeEnv());
      const base = revParse(root, `refs/heads/${branch}`);
      if (base && isAncestor(root, up, base)) {
        accept();
        return { ok: true, detail: 'up to date' };
      }
      const verdict = validateIncoming(root, base, up);
      if (!verdict.ok) return { ok: false, detail: scrubDetail(verdict.detail) };
      const env = storeEnv([
        ['user.name', STORE_BOT.name], ['user.email', STORE_BOT.email], ['commit.gpgsign', 'false'],
        ['rebase.autoStash', 'false'], ['rebase.autoSquash', 'false'], ['rebase.updateRefs', 'false'],
        ['merge.ff', 'only'],
      ]);
      if (!base || isAncestor(root, base, up)) {
        const ff = git(['merge', '-q', '--ff-only', up], root, env);
        if (!ff.ok) return { ok: false, detail: scrubDetail(`could not fast-forward the team store: ${ff.stderr}`) };
        accept();
        return { ok: true, detail: `took ${verdict.commits} new commit${verdict.commits === 1 ? '' : 's'}` };
      }
      // The marker says this rebase is ours: only then may a later writer undo it, should this process die (R76).
      fs.writeFileSync(rebaseMarkerFile(root), '');
      const rb = git(['rebase', '-q', up], root, env);
      if (!rb.ok) {
        if (rebaseState(root)) git(['rebase', '--abort'], root, env);
        if (!rebaseState(root)) fs.rmSync(rebaseMarkerFile(root), { force: true });
        return { ok: false, detail: scrubDetail(`could not rebase local commits onto the team remote, so nothing changed: ${rb.stderr}`) };
      }
      fs.rmSync(rebaseMarkerFile(root), { force: true });
      accept();
      return { ok: true, detail: `took ${verdict.commits} new commit${verdict.commits === 1 ? '' : 's'} and rebased local ones on them` };
    }, { waitMs });
  } catch (e) {
    if (e instanceof LockTimeoutError) return { ok: false, busy: true, detail: 'the team store is busy; it takes the fetched commits next time' };
    return { ok: false, detail: scrubDetail((e as Error).message) };
  }
}

/** When this machine last tried a fetch of the team remote (ms since the epoch), or null. Reads one small file. */
export function lastFetchAt(root: string): number | null {
  return readStamp(root);
}

/** When this machine last fetched and integrated the team remote successfully (ms since the epoch), or null. */
export function lastPullAt(root: string): number | null {
  return readStamp(root, pullStampFile(root));
}

function readStamp(root: string, file = fetchStampFile(root)): number | null {
  try {
    const raw = fs.readFileSync(file, 'utf8').trim();
    const n = Number(raw);
    return raw !== '' && Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

function writeStamp(root: string, at: Date, file = fetchStampFile(root)): void {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, String(at.getTime()));
    fs.renameSync(tmp, file);
  } catch {
    fs.rmSync(tmp, { force: true });
  }
}

/**
 * Fetch the team remote and bring its new commits in, at most once per throttle window per machine. The attempt
 * is stamped before the fetch, success or not, so an offline machine pays one timeout per window at most.
 */
export function fetchThrottled(
  root: string,
  opts: { force?: boolean; throttleMs?: number; now?: () => Date; timeoutMs?: number } = {},
): FetchResult {
  const store = checkStore(root);
  if (!store.ok) return { fetched: false, ok: false, detail: store.detail };
  if (store.solo) return { fetched: false, ok: true, detail: 'solo' };
  const now = (opts.now ?? (() => new Date()))();
  const throttleMs = opts.throttleMs ?? FETCH_THROTTLE_MS;
  const last = readStamp(root);
  if (!opts.force && last !== null) {
    const age = now.getTime() - last;
    if (age >= 0 && age < throttleMs) return { fetched: false, ok: true, detail: 'throttled' };
  }
  writeStamp(root, now);
  const f = fetchRemote(root, opts.timeoutMs ?? NET_TIMEOUT_MS);
  if (!f.ok) return { fetched: false, ok: false, detail: f.detail };
  const i = integrate(root);
  if (i.ok) writeStamp(root, now, pullStampFile(root));
  return { fetched: true, ok: i.ok, detail: i.detail };
}

/** Most output kept from an async network git call; the rest is dropped. */
const NET_OUTPUT_MAX = 64 * 1024;

/**
 * netGit without blocking the caller's event loop: git runs in its own process group, and on the timeout, an
 * abort or its own exit the whole group is killed, so a hung transport (or a grandchild holding the output open)
 * never outlives the call.
 */
export function netGitAsync(root: string, args: string[], timeoutMs: number, signal?: AbortSignal): Promise<NetResult> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ ok: false, stdout: '', stderr: 'stopped', timedOut: false });
      return;
    }
    const child = spawn('git', args, {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
      env: { ...process.env, ...storeEnv(), GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GCM_INTERACTIVE: 'never' },
    });
    let stdout = '';
    let stderr = '';
    const keep = (prev: string, chunk: Buffer): string => (prev.length >= NET_OUTPUT_MAX ? prev : prev + chunk.toString('utf8'));
    child.stdout.on('data', (c: Buffer) => (stdout = keep(stdout, c)));
    child.stderr.on('data', (c: Buffer) => (stderr = keep(stderr, c)));
    let why: 'timeout' | 'stopped' | null = null;
    let settled = false;
    const killGroup = (): void => {
      if (!child.pid) return;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // the group is gone
      }
    };
    const stop = (reason: 'timeout' | 'stopped'): void => {
      why ??= reason;
      killGroup();
    };
    const timer = setTimeout(() => stop('timeout'), timeoutMs);
    const onAbort = (): void => stop('stopped');
    signal?.addEventListener('abort', onAbort, { once: true });
    const finish = (code: number | null, error?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      killGroup(); // whatever git left running in its group
      child.stdout.destroy();
      child.stderr.destroy();
      const err = why === 'timeout' ? `timed out after ${Math.round(timeoutMs / 1000)} s` : why === 'stopped' ? 'stopped' : error ? error.message : stderr.trim();
      resolve({ ok: !error && why === null && code === 0, stdout: stdout.trim(), stderr: err, timedOut: why === 'timeout' });
    };
    child.on('error', (e) => finish(null, e));
    // `exit`, not `close`: a grandchild may hold the pipes open. Its output is read for a moment, then it is killed.
    child.on('exit', (code) => {
      child.once('close', () => finish(code));
      setTimeout(() => finish(code), 200).unref();
    });
  });
}

/**
 * fetchThrottled({ force: true }) for a caller whose event loop must stay free (the board server): the fetch runs
 * in a git child process, awaited; only the local integration (under the write lock, never across a network call)
 * runs in this process, and it waits for that lock briefly (BOARD_LOCK_WAIT_MS): when the lock stays busy the result
 * is `deferred` and the next pull merges. Stamps the attempt like fetchThrottled.
 */
export async function fetchNow(
  root: string,
  opts: { timeoutMs?: number; signal?: AbortSignal; now?: () => Date; lockWaitMs?: number } = {},
): Promise<FetchResult> {
  const store = checkStore(root);
  if (!store.ok) return { fetched: false, ok: false, detail: store.detail };
  if (store.solo) return { fetched: false, ok: true, detail: 'solo' };
  const now = opts.now ?? (() => new Date());
  writeStamp(root, now());
  const f = fetchDetail(await netGitAsync(root, FETCH_ARGS, opts.timeoutMs ?? NET_TIMEOUT_MS, opts.signal));
  if (!f.ok) return { fetched: false, ok: false, detail: f.detail };
  if (opts.signal?.aborted) return { fetched: false, ok: false, detail: 'stopped' };
  // A short wait only: the caller's event loop waits with it. A busy lock (a local commit, milliseconds) defers.
  const i = integrate(root, opts.lockWaitMs ?? BOARD_LOCK_WAIT_MS);
  if (i.busy) return { fetched: true, ok: false, deferred: true, detail: i.detail };
  if (i.ok) writeStamp(root, now(), pullStampFile(root));
  return { fetched: true, ok: i.ok, detail: i.detail };
}

/** Local commits the remote does not have; every local commit when the remote has none yet. */
function pending(root: string, branch: string): number {
  const local = revParse(root, `refs/heads/${branch}`);
  if (!local) return 0;
  const up = revParse(root, upstreamRef(branch));
  const r = git(['rev-list', '--count', local, ...(up ? [`^${up}`] : [])], root, storeEnv());
  const n = Number(r.stdout);
  return r.ok && Number.isFinite(n) ? n : 0;
}

/** How many local commits have not reached the team remote yet; 0 for a solo store (or no store). */
export function pendingCount(root: string): number {
  const store = checkStore(root);
  if (!store.ok || store.solo) return 0;
  return pending(root, storeBranch(root));
}

/**
 * The units (`<ns>/units/<id>`) that pendingCount's commits touch: those with an event file added in a local commit
 * the team remote does not have yet. One `git log` over the same range. Empty for a solo store (or no store).
 */
export function pendingUnits(root: string): Set<string> {
  const out = new Set<string>();
  const store = checkStore(root);
  if (!store.ok || store.solo) return out;
  const branch = storeBranch(root);
  const local = revParse(root, `refs/heads/${branch}`);
  if (!local) return out;
  const up = revParse(root, upstreamRef(branch));
  const r = git(
    ['--literal-pathspecs', 'log', '--no-renames', '--diff-filter=A', '--name-only', '-z', '--format=', local, ...(up ? [`^${up}`] : [])],
    root, storeEnv(),
  );
  if (!r.ok) return out;
  for (const file of r.stdout.split('\0')) {
    // Greedy: the last `/units/` is the container, as the layout puts it.
    const m = /^(.+\/units\/[^/]+)\/events\/[^/]+\.json$/.exec(file.trim());
    if (m) out.add(m[1]!);
  }
  return out;
}

/**
 * How many event files under the store folder `rel` (a unit, `<ns>/units/<id>`) the team remote does not have yet:
 * the ones added on this branch since the last upstream it accepted, or all of them before the first push. Local
 * git only; 0 for a solo store (or no store).
 */
export function pendingEvents(root: string, rel: string): number {
  const store = checkStore(root);
  if (!store.ok || store.solo) return 0;
  const local = revParse(root, `refs/heads/${storeBranch(root)}`);
  if (!local) return 0;
  const up = revParse(root, upstreamRef(storeBranch(root)));
  const events = path.posix.join(rel, 'events');
  const r = up
    ? git(['diff', '--name-only', '--no-renames', '--diff-filter=A', `${up}...${local}`, '--', events], root, storeEnv())
    : git(['ls-tree', '-r', '--name-only', local, '--', events], root, storeEnv());
  return r.ok ? r.stdout.split('\n').filter((f) => f.endsWith('.json')).length : 0;
}

/**
 * Why sync is stuck, read from the store's refs with local git only (no network), or null. Sync keeps a refused
 * upstream in its incoming ref and never moves the accepted one, so a refusal stays visible here until it is fixed:
 * - the upstream was rewritten (R75): the accepted upstream is not in what was fetched;
 * - the fetched range was refused (R73): it is not in the local branch and the incoming check says no.
 * A range that is merely not applied yet (another process between its fetch and its integration) is not stuck, nor
 * is an incoming ref at or behind the accepted one: a push moves the accepted ref, and only the next fetch can say
 * more. A rewind to an older commit is still refused by the fetch that brings it in (integrate).
 */
export function syncRefusal(root: string): string | null {
  const store = checkStore(root);
  if (!store.ok || store.solo) return null;
  const branch = storeBranch(root);
  const up = revParse(root, incomingRef(branch));
  const accepted = revParse(root, upstreamRef(branch));
  if (!up) return null; // never fetched, or the branch is gone upstream (not told apart from a failed fetch here)
  // Incoming at or behind what was accepted: our own push moved the accepted ref since the last fetch (or a fetch
  // that started before that push landed after it). Nothing new came in, so there is nothing to refuse.
  if (accepted && isAncestor(root, up, accepted)) return null;
  if (accepted && !isAncestor(root, accepted, up)) {
    return rewrittenDetail(branch, accepted);
  }
  const base = revParse(root, `refs/heads/${branch}`);
  if (base && isAncestor(root, up, base)) return null;
  const verdict = validateIncoming(root, base, up);
  return verdict.ok ? null : scrubDetail(verdict.detail);
}

/**
 * Whether the store file at `rel` is on the team remote, as far as this machine knows: the last upstream it
 * accepted has it. Local only (no network); false for a solo store or before the first push.
 */
export function onRemote(root: string, rel: string): boolean {
  const up = revParse(root, upstreamRef(storeBranch(root)));
  return up !== null && git(['cat-file', '-e', `${up}:${rel}`], root, storeEnv()).ok;
}

/** Why a `[remote rejected]` push lost a race for the ref on the remote, not a refusal (R78). */
const REF_RACE = /incorrect old value|cannot lock ref|failed to update ref|stale info/i;

/**
 * Whether push output says another push got there first, so fetch, check, rebase and retry: a plain `[rejected]`
 * (fetch first, non-fast-forward), or a `[remote rejected]` whose reason is a ref-update race (two pushes passed the
 * remote's checks at once). Any other `[remote rejected]` (a hook, a protected branch) is the remote saying no,
 * reported at once (R78).
 */
export function isPushRace(output: string): boolean {
  return output.split('\n').some((line) => /\[rejected\]/.test(line) || (/\[remote rejected\]/.test(line) && REF_RACE.test(line)));
}

/** Push the branch, rebasing onto the remote and retrying on a reject. The caller holds the push lock. */
function pushUnlocked(root: string, retries: number, timeoutMs: number, refresh: () => void): PushResult {
  for (let attempt = 0; ; attempt++) {
    const branch = storeBranch(root);
    const count = pending(root, branch);
    if (count === 0) return { ok: true, pushed: false, detail: 'up to date' };
    const ref = `refs/heads/${branch}`;
    // The branch ref, never HEAD: a rebase elsewhere may have HEAD detached. A plain refspec: never a forced update.
    refresh(); // a live holder never looks stale (R77)
    const p = netGit(root, ['push', '--porcelain', '--set-upstream', REMOTE, `${ref}:${ref}`], timeoutMs);
    if (p.ok) {
      // The remote now holds what we pushed (git moved the accepted ref to it): keep the incoming ref in step, so
      // nothing reading the refs at rest mistakes our own push for a rewrite before the next fetch.
      const pushed = revParse(root, upstreamRef(branch));
      if (pushed) git(['update-ref', incomingRef(branch), pushed], root, storeEnv());
      return { ok: true, pushed: true, detail: `pushed ${count} commit${count === 1 ? '' : 's'}` };
    }
    const rejected = !p.timedOut && isPushRace(`${p.stdout}\n${p.stderr}`);
    if (!rejected) {
      return { ok: false, pushed: false, detail: scrubDetail(`push failed: ${[p.stdout, p.stderr].filter(Boolean).join(' ') || 'no output'}`) };
    }
    if (attempt >= retries) {
      return { ok: false, pushed: false, detail: `push rejected ${attempt + 1} times: the team remote kept moving` };
    }
    const f = fetchRemote(root, timeoutMs);
    if (!f.ok) return { ok: false, pushed: false, detail: f.detail };
    writeStamp(root, new Date());
    const i = integrate(root);
    if (!i.ok) return { ok: false, pushed: false, detail: i.detail };
    writeStamp(root, new Date(), pullStampFile(root));
  }
}

/**
 * Push local commits to the team remote. A reject fetches, rebases (holding the write lock for that step only)
 * and retries. Never forces. Waits a bounded time for a push already running on this machine; past that it
 * reports the commits pending (ok, not pushed): the running one pushes them (R77).
 */
export function pushWithRetry(root: string, opts: { retries?: number; timeoutMs?: number; lockWaitMs?: number } = {}): PushResult {
  const store = checkStore(root);
  if (!store.ok) return { ok: false, pushed: false, detail: store.detail };
  if (store.solo) return { ok: true, pushed: false, detail: 'solo' };
  try {
    return withLock(
      pushLockFile(root),
      (refresh) => pushUnlocked(root, opts.retries ?? PUSH_RETRIES, opts.timeoutMs ?? NET_TIMEOUT_MS, refresh),
      { staleMs: PUSH_LOCK_STALE_MS, waitMs: opts.lockWaitMs ?? PUSH_LOCK_WAIT_MS },
    );
  } catch (e) {
    if (e instanceof LockTimeoutError) {
      const n = pending(root, storeBranch(root));
      return { ok: true, pushed: false, detail: `pending: another push on this machine is still running, and it pushes these ${n} commit${n === 1 ? '' : 's'} too` };
    }
    return { ok: false, pushed: false, detail: scrubDetail((e as Error).message) };
  }
}

function touch(file: string): void {
  try {
    fs.writeFileSync(file, '');
  } catch {
    // the store's .git is gone: nothing to sync
  }
}

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Ask for a background push after a local commit. The dirty flag is set first, then the push lock is tested: a
 * running sync either sees the flag before it finishes or re-checks it after releasing the lock, so no request is
 * lost. With no sync running, a detached `team sync --quiet` is started.
 */
export function kickBackgroundSync(root: string, cliPath: string): void {
  const store = checkStore(root);
  if (!store.ok || store.solo) return;
  touch(dirtyFile(root));
  if (lockHeld(pushLockFile(root), PUSH_LOCK_STALE_MS)) return;
  startSyncProcess(root, cliPath);
}

/**
 * Start a detached `team sync --quiet` for the store and return at once. Spawns no git: callers that must not
 * block (the server's timer) check what they need from files first.
 */
export function startSyncProcess(root: string, cliPath: string): void {
  try {
    const child = spawn(process.execPath, [cliPath, 'team', 'sync', '--quiet'], {
      cwd: root,
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, HARNESS_VAULT: root },
    });
    child.on('error', () => undefined); // the next write, hook or timer starts another
    child.unref();
  } catch {
    // as above
  }
}

/**
 * Run git's own housekeeping attached, under its own gc lock (never the write lock: a long repack must not hold up
 * writers), skipped when another gc runs (Task 13 carry).
 */
function maintain(root: string): void {
  try {
    withLock(gcLockFile(root), () => {
      git(['gc', '--auto', '--quiet'], root, storeEnv([['gc.auto', '6700'], ['gc.autoDetach', 'false'], ['maintenance.autoDetach', 'false']]));
    }, { staleMs: GC_LOCK_STALE_MS, waitMs: 0 });
  } catch {
    // busy: next time
  }
}

/**
 * The background sync: fetch (throttled), then, holding the push lock, push while the dirty flag is set, clearing
 * it before each push and refreshing the lock's stamp. One hold makes at most PUSHES_PER_HOLD pushes; after each
 * release the flag is checked again and the loop takes the lock anew, so a request made during the last push is
 * not lost and a waiting foreground push gets its turn (R77). Exits at once when another sync holds the push lock:
 * that one sees the flag.
 */
export function runSyncLoop(root: string): { ok: boolean; detail: string } {
  const store = checkStore(root);
  if (!store.ok) return { ok: false, detail: store.detail };
  if (store.solo) return { ok: true, detail: 'solo' };
  touch(dirtyFile(root)); // a run is itself a request
  let last: { ok: boolean; detail: string } = { ok: true, detail: 'up to date' };
  let first = true;
  for (;;) {
    try {
      withLock(pushLockFile(root), (refresh) => {
        if (first) {
          first = false;
          const f = fetchThrottled(root);
          if (!f.ok) {
            last = { ok: false, detail: f.detail };
            return;
          }
        }
        // At most PUSHES_PER_HOLD pushes, then release: a flag still set sends the loop round again (R77).
        for (let n = 0; n < PUSHES_PER_HOLD && fs.existsSync(dirtyFile(root)); n++) {
          fs.rmSync(dirtyFile(root), { force: true });
          const p = pushUnlocked(root, PUSH_RETRIES, NET_TIMEOUT_MS, refresh);
          last = { ok: p.ok, detail: p.detail };
          if (!p.ok) return;
        }
      }, { staleMs: PUSH_LOCK_STALE_MS, waitMs: 0 });
    } catch (e) {
      if (e instanceof LockTimeoutError) return { ok: true, detail: 'another sync is running and will push' };
      return { ok: false, detail: scrubDetail((e as Error).message) };
    }
    if (!last.ok || !fs.existsSync(dirtyFile(root))) break;
    sleep(100); // let a waiting foreground push in between holds
  }
  if (last.ok) maintain(root);
  return last;
}
