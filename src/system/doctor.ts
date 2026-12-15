import fs from 'node:fs';
import path from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import { roleWiring } from '../brief/roles.js';
import { DEFAULTS } from '../config/defaults.js';
import { inferProfile, type InferredProfile } from '../config/infer.js';
import { findGitRoot, loadFileLayer, userConfigPath, type LoadedConfig } from '../config/load.js';
import type { HarnessConfig } from '../config/schema.js';
import type { ConfigError, RoleName } from '../contracts/header.js';
import { remoteUrl } from '../git/exec.js';
import { VERSION } from '../index.js';
import type { ToolContext } from '../registry/tools.js';
import { lockHeld } from '../store/lock.js';
import { writeLockFile } from '../store/log.js';
import { toolNamespace } from '../store/namespace.js';
import { homeRelative } from '../store/paths.js';
import { displayRemote } from '../store/remote.js';
import { resolveActor, type Actor } from '../team/identity.js';
import { lastFetchAt, pendingCount, scrubDetail, syncRefusal } from '../team/sync.js';
import { hasOrigin } from '../team/wiring.js';
import { safeText } from '../text/safe.js';

const shownRemote = (url: string | null): string | null => (url === null ? null : displayRemote(url));

export interface DoctorReport {
  profile: InferredProfile;
  layers: LoadedConfig['layers'];
  errors: ConfigError[];
  deprecations: string[];
  roles: Record<RoleName, string[] | 'unwired'>;
  kits: Array<{ name: string; dir: string; docs: number; rules: number }>;
  environments: NonNullable<HarnessConfig['environments']>;
  team: TeamHealth;
  build: { dist: boolean; version: string | null; matches: boolean };
  proposed_repo_config: string;
}

/**
 * The team store as this machine sees it, from local files and local git only (never the network): where it is,
 * the remote it syncs with (credentials hidden, R54), who writes as whom, commits not pushed yet, when a fetch was
 * last tried, whether the write lock is held, and why sync is stuck, if it is.
 */
export interface TeamHealth {
  /** The store folder (`team.path`, or HARNESS_VAULT), home-relative. */
  path: string;
  /** Whether a store (a git repository) is there. */
  store: boolean;
  /** The store's `origin`, credentials hidden; null for a solo store or no store. */
  remote: string | null;
  /** The config sets `team.remote`, but this store has no origin: the machine has not joined (R34), never solo. */
  notJoined: boolean;
  /** `team.remote` from the config, credentials hidden. */
  configuredRemote: string | null;
  /** When not joined, the command that joins, as `team status` prints it; null when the url may hold a credential. */
  joinCommand: string | null;
  /** Who writes: email and display name as the tools resolve them; both null when no email is set. */
  identity: { email: string | null; name: string | null };
  /** Local commits the team remote does not have yet. */
  pending: number;
  /** When this machine last tried a fetch (ISO), or null. */
  lastFetch: string | null;
  /** Whether a live process holds the store's write lock right now. */
  lockHeld: boolean;
  /** Why sync refuses what it fetched (R73, R75), or null. */
  syncRefusal: string | null;
}

/** The identity fix, as the tools word it. */
const IDENTITY_FIX = 'set it with `git config --global user.email you@example.com` (or set HARNESS_IDENTITY)';

/**
 * `harness team join <url>` with the url as `team status` shows it (userinfo of a scheme url dropped, an scp user
 * kept), or null when the url has a query or fragment or still looks credential-shaped: then it is not printed.
 */
function joinCommandFor(url: string): string | null {
  const shown = scrubDetail(url);
  if (/[?#]/.test(shown) || displayRemote(url).startsWith('(')) return null;
  return `harness team join ${shown}`;
}

function teamHealth(ctx: ToolContext): TeamHealth {
  const root = ctx.vault;
  const store = fs.existsSync(path.join(root, '.git'));
  const joined = store && hasOrigin(root);
  const configured = ctx.config.config.team?.remote ?? null;
  let actor: Actor | null = ctx.actor ?? null;
  if (!actor) {
    try {
      actor = resolveActor(ctx.cwd, ctx.env);
    } catch {
      actor = null;
    }
  }
  const notJoined = Boolean(configured) && !joined;
  const stamp = store ? lastFetchAt(root) : null;
  const refusal = joined ? syncRefusal(root) : null;
  return {
    path: homeRelative(root),
    store,
    remote: joined ? shownRemote(remoteUrl(root)) : null,
    notJoined,
    configuredRemote: shownRemote(configured),
    joinCommand: notJoined && configured ? joinCommandFor(configured) : null,
    identity: { email: actor ? safeText(actor.email, 200) : null, name: actor ? safeText(actor.name, 200) : null },
    pending: joined ? pendingCount(root) : 0,
    lastFetch: stamp === null ? null : new Date(stamp).toISOString(),
    lockHeld: store && lockHeld(writeLockFile(root)),
    syncRefusal: refusal === null ? null : safeText(refusal, 500),
  };
}

function renderTeam(t: TeamHealth): string[] {
  const lines = ['## Team', ''];
  lines.push(`- store: ${t.path}${t.store ? '' : ' (none yet)'}`);
  if (t.remote) lines.push(`- remote: ${t.remote}`);
  else if (t.notJoined) {
    const fix = t.joinCommand ? `Run \`${t.joinCommand}\` to join it.` : 'Run `harness team join` with the team.remote from your config to join it.';
    lines.push(`- remote: not joined. team.remote is ${t.configuredRemote}, but this machine has not joined the team store yet, so nothing syncs. ${fix}`);
  } else lines.push('- remote: none (solo, nothing leaves this machine)');
  lines.push(`- identity: ${t.identity.email ? `${t.identity.name} <${t.identity.email}>` : `no email found; ${IDENTITY_FIX}`}`);
  if (t.remote) {
    lines.push(`- sync: ${t.pending === 0 ? 'nothing waiting to push' : `${t.pending} change${t.pending === 1 ? '' : 's'} not synced yet`}`);
    lines.push(`- last fetch tried: ${t.lastFetch ?? 'never'}`);
    if (t.syncRefusal) lines.push(`- sync is stuck: ${t.syncRefusal}`);
  }
  if (t.store) lines.push(`- write lock: ${t.lockHeld ? 'held by a running process' : 'free'}`);
  return lines;
}

/** YAML for a `.harness.yaml` built from the inferred profile. */
export function proposeRepoConfig(profile: InferredProfile): string {
  const get = (field: string) => profile.guesses.find((g) => g.field === field)?.value;
  const commands: Record<string, string> = {};
  for (const name of ['check', 'test', 'lint', 'typecheck', 'e2e', 'boot', 'install']) {
    const v = get(`commands.${name}`);
    if (v) commands[name] = v;
  }
  const repo: Record<string, unknown> = { base_branch: get('base_branch') ?? 'main' };
  if (Object.keys(commands).length) repo.commands = commands;
  const pm = get('package_manager');
  if (pm) repo.constraints = { package_manager: pm };
  repo.capabilities = { isolation: 'worktree', browser_ui: false };
  const doc = { schema: 1, repos: { [profile.namespace]: repo } };
  const header = ['# Proposed by `system doctor` from repository inference.', ...profile.guesses.map((g) => `# ${g.field}: ${g.value}  (${g.evidence})`)].join('\n');
  return `${header}\n${stringifyYaml(doc, { lineWidth: 0 })}`;
}

/**
 * The namespace the tools use for this checkout, so the proposed `repos:` key matches it: in team mode a checkout
 * without a usable origin is `local/<hash>/<dir>`, not the inferred `local/<dir>` (R58). The inferred one when no
 * identity resolves (the tools refuse to write then anyway).
 */
function proposedNamespace(ctx: ToolContext, inferred: string): string {
  try {
    return toolNamespace(ctx);
  } catch {
    return inferred;
  }
}

function buildHealth(root: string): DoctorReport['build'] {
  const file = path.join(root, 'dist', 'index.js');
  if (!fs.existsSync(file)) return { dist: false, version: null, matches: false };
  const version = /VERSION\s*=\s*['"]([^'"]+)['"]/.exec(fs.readFileSync(file, 'utf8'))?.[1] ?? null;
  return { dist: true, version, matches: version === VERSION };
}

/** Read-only health and configuration report for the current checkout. */
export function runDoctor(ctx: ToolContext): DoctorReport {
  const inferred = inferProfile(ctx.cwd);
  const profile = { ...inferred, namespace: proposedNamespace(ctx, inferred.namespace) };
  return {
    profile,
    layers: ctx.config.layers,
    errors: ctx.config.errors,
    deprecations: ctx.config.deprecations ?? [],
    roles: roleWiring(ctx.config.config),
    kits: ctx.config.kits.map((k) => ({ name: k.name, dir: k.dir, docs: k.docs.length, rules: k.rules.length })),
    environments: ctx.config.config.environments ?? [],
    team: teamHealth(ctx),
    build: buildHealth(ctx.root),
    proposed_repo_config: proposeRepoConfig(profile),
  };
}

export function renderDoctor(r: DoctorReport): string {
  const lines = ['# harness doctor', '', `## Repo profile (${r.profile.namespace})`, ''];
  lines.push(...(r.profile.guesses.length ? r.profile.guesses.map((g) => `- ${g.field}: \`${g.value}\` — ${g.evidence}`) : ['- nothing inferred']));
  lines.push('', '## Config layers', '', ...r.layers.map((l) => `- ${l.name}: ${l.file ?? '(none)'} ${l.ok ? 'ok' : 'SKIPPED'}`));
  if (r.errors.length) lines.push('', 'Problems:', ...r.errors.map((e) => `- ${e.file}${e.line !== null ? `:${e.line}` : ''} ${e.path ? `at ${e.path}: ` : ''}${e.message}`));
  if (r.deprecations.length) lines.push('', 'Deprecated (still accepted, please update the file):', ...r.deprecations.map((d) => `- ${d}`));
  lines.push('', '## Roles', '', ...Object.entries(r.roles).map(([role, w]) => `- ${role}: ${w === 'unwired' ? 'unwired' : w.join(', ')}`));
  lines.push('', '## Kits', '', ...(r.kits.length ? r.kits.map((k) => `- ${k.name}: ${k.docs} doc(s), ${k.rules} rule(s)`) : ['- none']));
  lines.push('', '## Environments', '', ...(r.environments.length ? r.environments.map((e) => `- ${e.name} (${e.role ?? 'no role'}): ${e.url ?? 'no url'}`) : ['- none']));
  lines.push('', ...renderTeam(r.team));
  lines.push('', '## Build', '', `- dist present: ${r.build.dist}; dist version ${r.build.version ?? 'unknown'} ${r.build.matches ? 'matches' : 'does NOT match'} package ${VERSION}`);
  lines.push('', '## Proposed .harness.yaml', '', '```yaml', r.proposed_repo_config.trimEnd(), '```');
  return lines.join('\n');
}

/** `key.path → layer` for every leaf of the merged config. */
export function provenance(ctx: ToolContext): Record<string, string> {
  const layers: Array<{ name: string; config: Partial<HarnessConfig> }> = [{ name: 'defaults', config: DEFAULTS }];
  for (const k of ctx.config.kits) layers.push({ name: `kit:${k.name}`, config: k.fragment });
  const user = loadFileLayer('user', userConfigPath(ctx.env));
  if (user.config) layers.push({ name: 'user', config: user.config });
  const root = findGitRoot(ctx.cwd);
  const repo = loadFileLayer('repo', root ? path.join(root, '.harness.yaml') : null);
  if (repo.config) layers.push({ name: 'repo', config: repo.config });

  const out: Record<string, string> = {};
  const walk = (value: unknown, prefix: string, layer: string) => {
    if (typeof value === 'object' && value !== null && !Array.isArray(value) && Object.keys(value).length) {
      for (const [k, v] of Object.entries(value)) walk(v, prefix ? `${prefix}.${k}` : k, layer);
    } else if (value !== undefined) {
      out[prefix] = layer;
    }
  };
  for (const layer of layers) walk(layer.config, '', layer.name);
  return out;
}
