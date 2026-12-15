import fs from 'node:fs';
import path from 'node:path';
import { parseDiff } from '../analysis/diff-parse.js';
import { piiAudit } from '../analysis/pii.js';
import { loadConfig, type LoadedConfig } from '../config/load.js';
import '../gates/index.js';
import { isProtected } from '../git/diff.js';
import { currentBranch, git, gitRoot } from '../git/exec.js';
import { resolveMode, UnknownModeError } from '../modes.js';
import { resolveGates, transitionAllowed, type ResolvedGate } from '../registry/gates.js';
import { nextStageFor } from '../registry/stages.js';
import { own } from '../store/own.js';
import { vaultRoot } from '../store/paths.js';
import type { StageName } from '../store/state.js';
import type { SyncMode } from '../team/wiring.js';
import { readSharedDoc } from '../store/workdir.js';
import { shownFields } from '../text/safe.js';
import type { HookPayload } from './adapter.js';
import { KEY_ASSIGNMENT, KEY_WORDS, LONG_TOKEN, PEM } from './credentials.js';
import { resolveUnitRecord, type ResolvedUnit } from './resolve-unit.js';
import { preBashTeam, preEdit, preUnit, stopTeamParts } from './team.js';

export interface GuardDeps {
  env: NodeJS.ProcessEnv;
  now: () => Date;
  vault?: string;
  config?: LoadedConfig;
  /** How a heartbeat's commit syncs; `background` (a detached push) when absent. Tests use `off`. */
  syncMode?: SyncMode;
}

export type GuardOutcome = 'block' | 'warn' | 'pass' | 'silent';

export interface GuardReport {
  id: string;
  outcome: GuardOutcome;
  message?: string;
}

export interface PreBashResult {
  block: boolean;
  messages: string[];
  guards: GuardReport[];
  /** Why to ask the person before the command runs (§7.5), or null. A block wins over it. */
  ask: string | null;
}

export const OVERSIZE_BYTES = 5 * 1024 * 1024;

const GIT_COMMIT = /\bgit\b[^|;&]*\bcommit\b/;
const GIT_PUSH = /\bgit\b[^|;&]*\bpush\b/;
const PR_CREATE = /\b(pr|pull-request|pull_request|merge-request|mr)\s+create\b|\bpull-request\b|\bmerge-request\b/;
const UNIT_ADVANCE = /\bunit\s+advance\b/;


interface Ctx {
  payload: HookPayload;
  deps: GuardDeps;
  command: string;
  root: string | null;
  config: LoadedConfig;
  vault: string;
  unit: ResolvedUnit | null;
  staged: string | null;
}

function stagedDiff(ctx: Ctx): string {
  if (ctx.staged === null) {
    const r = ctx.root ? git(['diff', '--cached', '--unified=0'], ctx.root) : { ok: false, stdout: '' };
    ctx.staged = r.ok ? r.stdout : '';
  }
  return ctx.staged;
}

function modeFor(ctx: Ctx) {
  const name = ctx.unit?.state.mode ?? 'thorough';
  try {
    return resolveMode(name, ctx.config.config);
  } catch (e) {
    if (e instanceof UnknownModeError) return resolveMode('thorough', ctx.config.config);
    throw e;
  }
}

async function gatesFor(ctx: Ctx, stage: StageName): Promise<ResolvedGate[]> {
  const unit = ctx.unit!;
  return resolveGates(stage, { state: unit.state, config: ctx.config.config, unitDir: unit.dir, worktree: unit.state.worktree, cwd: ctx.payload.cwd, vault: ctx.vault, readDoc: (name) => readSharedDoc(ctx.vault, unit.state, name) }, modeFor(ctx));
}

function gateLines(gates: ResolvedGate[]): string[] {
  return gates.map((g) => `- ${g.id} [${g.severity}] ${g.status}${g.remedy ? ` — ${g.remedy}` : ''}`);
}

type Guard = (ctx: Ctx) => Promise<GuardReport> | GuardReport;

const noBypassFlags: Guard = ({ command }) => {
  if (GIT_COMMIT.test(command) && /\s--no-(verify|gpg-sign)\b/.test(command)) {
    return { id: 'no_bypass_flags', outcome: 'block', message: 'verification bypass flags (--no-verify, --no-gpg-sign) are not allowed on git commit' };
  }
  if (GIT_PUSH.test(command) && /\s(--force|-f)\b/.test(command) && !/--force-with-lease/.test(command)) {
    return { id: 'no_bypass_flags', outcome: 'block', message: 'force pushes must use --force-with-lease' };
  }
  return { id: 'no_bypass_flags', outcome: GIT_COMMIT.test(command) || GIT_PUSH.test(command) ? 'pass' : 'silent' };
};

const protectedBranch: Guard = (ctx) => {
  const { command } = ctx;
  if (!GIT_PUSH.test(command)) return { id: 'protected_branch', outcome: 'silent' };
  const explicit = /\bpush\b(?:\s+(?:--\S+|-\w))*\s+\S+\s+(?:\S+:)?([^\s:]+)/.exec(command)?.[1];
  const target = explicit ?? (ctx.root ? currentBranch(ctx.root) : null);
  if (!target) return { id: 'protected_branch', outcome: 'pass' };
  const patterns = ctx.config.config.protected_branches ?? [];
  if (!isProtected(target, patterns)) return { id: 'protected_branch', outcome: 'pass' };
  const override = ctx.deps.env.HARNESS_ALLOW_PROTECTED === '1' || /#\s*harness:\s*allow-protected/.test(command);
  if (override) return { id: 'protected_branch', outcome: 'warn', message: `pushing to protected branch ${target} with an explicit override` };
  return { id: 'protected_branch', outcome: 'block', message: `push to protected branch "${target}" refused (protected_branches: ${patterns.join(', ')}); set HARNESS_ALLOW_PROTECTED=1 or append "# harness: allow-protected" if this is intended` };
};

const credentialScan: Guard = (ctx) => {
  if (!GIT_COMMIT.test(ctx.command)) return { id: 'credential_scan', outcome: 'silent' };
  const hits: string[] = [];
  for (const file of parseDiff(stagedDiff(ctx))) {
    for (const { line, text } of file.added) {
      if (PEM.test(text) || KEY_ASSIGNMENT.test(text) || (LONG_TOKEN.test(text) && KEY_WORDS.test(text))) hits.push(`${file.path}:${line}`);
    }
  }
  if (!hits.length) return { id: 'credential_scan', outcome: 'pass' };
  return { id: 'credential_scan', outcome: 'block', message: `credential-shaped content staged at ${hits.join(', ')}; move secrets to ~/.harness/.env or the host's secret store and unstage the file` };
};

const oversizeFile: Guard = (ctx) => {
  if (!GIT_COMMIT.test(ctx.command) || !ctx.root) return { id: 'oversize_file', outcome: 'silent' };
  const r = git(['diff', '--cached', '--name-only', '--diff-filter=AM'], ctx.root);
  if (!r.ok) return { id: 'oversize_file', outcome: 'pass' };
  const big = r.stdout.split('\n').filter(Boolean).filter((rel) => {
    try { return fs.statSync(path.join(ctx.root!, rel)).size > OVERSIZE_BYTES; } catch { return false; }
  });
  if (!big.length) return { id: 'oversize_file', outcome: 'pass' };
  return { id: 'oversize_file', outcome: 'block', message: `staged file(s) over ${OVERSIZE_BYTES / 1024 / 1024} MB: ${big.join(', ')}; unstage them or use large-file storage` };
};

const piiSinkWarn: Guard = (ctx) => {
  if (!GIT_COMMIT.test(ctx.command)) return { id: 'pii_sink_warn', outcome: 'silent' };
  const findings = piiAudit(parseDiff(stagedDiff(ctx)));
  if (!findings.length) return { id: 'pii_sink_warn', outcome: 'pass' };
  return { id: 'pii_sink_warn', outcome: 'warn', message: `personal data heading to a sink in staged lines: ${findings.map((f) => `${f.file}:${f.line} [${f.sink}]`).join(', ')}; record a pii audit or waiver before committing` };
};

const commitGate: Guard = async (ctx) => {
  if (!GIT_COMMIT.test(ctx.command) || !ctx.unit) return { id: 'commit_gate', outcome: 'silent' };
  const gates = await gatesFor(ctx, 'build');
  const verdict = transitionAllowed(gates);
  if (verdict.ok) return { id: 'commit_gate', outcome: 'pass' };
  return { id: 'commit_gate', outcome: 'block', message: [`build gates failing for ${ctx.unit.id}:`, ...gateLines(verdict.blocking)].join('\n') };
};

const prGate: Guard = async (ctx) => {
  if (!(GIT_PUSH.test(ctx.command) || PR_CREATE.test(ctx.command)) || !ctx.unit) return { id: 'pr_gate', outcome: 'silent' };
  const gates = await gatesFor(ctx, 'pr');
  const verdict = transitionAllowed(gates);
  if (verdict.ok) return { id: 'pr_gate', outcome: 'pass' };
  return { id: 'pr_gate', outcome: 'block', message: [`pr gates failing for ${ctx.unit.id}:`, ...gateLines(verdict.blocking)].join('\n') };
};

const transitionPreview: Guard = async (ctx) => {
  if (!UNIT_ADVANCE.test(ctx.command) || !ctx.unit) return { id: 'transition_preview', outcome: 'silent' };
  const mode = modeFor(ctx);
  const stage = ctx.unit.state.stage;
  const gates = await gatesFor(ctx, stage);
  const next = nextStageFor(stage, { skip: mode.skip_stages, browserUi: Boolean(own(ctx.config.config.repos, ctx.unit.state.repo)?.capabilities?.browser_ui) });
  return { id: 'transition_preview', outcome: 'warn', message: [`${ctx.unit.id}: leaving ${stage}${next ? ` for ${next}` : ''} depends on:`, ...(gates.length ? gateLines(gates) : ['- no gates'])].join('\n') };
};

const GUARDS: Guard[] = [noBypassFlags, protectedBranch, credentialScan, oversizeFile, piiSinkWarn, commitGate, prGate, transitionPreview];

function buildCtx(payload: HookPayload, deps: GuardDeps): Ctx {
  const root = gitRoot(payload.cwd);
  const config = deps.config ?? loadConfig({ cwd: payload.cwd, env: deps.env });
  const vault = deps.vault ?? vaultRoot(deps.env, config.config.team?.path);
  const unit = root ? resolveUnitRecord(payload.cwd, vault, deps.env, config) : null;
  return { payload, deps, command: payload.command ?? '', root, config, vault, unit, staged: null };
}

/** Run every pre-bash guard in order; any block wins, warnings are collected. */
export async function runPreBash(payload: HookPayload, deps: GuardDeps): Promise<PreBashResult> {
  const ctx = buildCtx(payload, deps);
  const guards: GuardReport[] = [];
  for (const guard of GUARDS) {
    try {
      guards.push(await guard(ctx));
    } catch (e) {
      guards.push({ id: guard.name || 'guard', outcome: 'warn', message: `guard failed: ${e instanceof Error ? e.message : String(e)}` });
    }
  }
  const messages = guards.filter((g) => g.message && (g.outcome === 'block' || g.outcome === 'warn')).map((g) => `${g.id}: ${g.message}`);
  const ask = preBashTeam(payload, deps, { config: ctx.config, vault: ctx.vault, unit: ctx.unit });
  return { block: guards.some((g) => g.outcome === 'block'), messages, guards, ask };
}

/** Edit, Write and MultiEdit (§7.5): ask when the edited file's unit is held by someone else now; heartbeat. */
export async function runPreEdit(payload: HookPayload, deps: GuardDeps): Promise<{ ask: string | null }> {
  return { ask: preEdit(payload, deps) };
}

/** The harness unit tool (§7.5, R65): ask on a start, claim, advance or depend call carrying a token; heartbeat. */
export async function runPreUnit(payload: HookPayload, deps: GuardDeps): Promise<{ ask: string | null }> {
  return { ask: preUnit(payload, deps) };
}

/** Stop hook: the one-line status of the unit implied by the branch, with its holder and unsynced events, or nothing. */
export async function runStop(payload: HookPayload, deps: GuardDeps): Promise<{ message: string }> {
  const ctx = buildCtx(payload, deps);
  if (!ctx.unit) return { message: '' };
  const s = ctx.unit.state;
  const team = stopTeamParts(payload.cwd, payload, ctx.unit, { vault: ctx.vault, config: ctx.config }, deps);
  const { mode, branch } = shownFields(s); // teammate-set: cleaned and capped
  return { message: [s.id, s.stage, `cycle ${s.cycle}`, mode, branch ?? 'no branch', ...team].join(' · ') };
}
