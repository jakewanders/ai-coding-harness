import type { EvidenceKind } from '../evidence/kinds.js';
import { STATE_SCHEMA } from './schema.js';

export { STATE_SCHEMA };

export type StageName = 'define' | 'build' | 'review' | 'walkthrough' | 'pr' | 'wrap_up';
export type UnitKind = 'feature' | 'bug' | 'chore' | 'unknown';
/** Where a unit comes from; `unit start` takes exactly these. */
export const SOURCE_KINDS = ['ticket', 'pr', 'url', 'file', 'conversation', 'text'] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];
export type ReviewVerdict = 'ship' | 'needs_attention' | 'not_ready';

export interface RunRecord { id: string; command: string; exit: number; summary: string; log: string; started_at: string; ended_at: string; cycle?: number }
export interface CommitRecord { sha: string; message: string; at: string; cycle: number; files?: string[] }
export interface Thread { id: string; author: string; body: string; path?: string; line?: number; resolved: boolean }
export interface PrRecord { url: string; number: number | null; base: string; head: string; opened_at: string; threads: Thread[] }
export interface TimerRecord { stage: StageName; started_at: string; ended_at: string | null; idle_gaps_ms: number }
export interface EvidenceRecord { kind: EvidenceKind; cycle: number; recorded_at: string; payload: unknown }
export interface Report {
  stage: string; cycle: number; outcome: 'done' | 'blocked' | 'failed'; summary: string; questions: string[]
  verdict?: ReviewVerdict; artifacts: Record<string, string>; at: string
  /** A build report that arrived after `vcs commit` moved the unit to review (R61). Kept, never routed on. */
  late?: boolean
  /** Set by replay, never by an event: the questions answered after this report was recorded. */
  answered?: string[]
}

export interface UnitState {
  schema: 2; id: string; repo: string; tracked: boolean
  source: { kind: SourceKind; ref: string | null; pinned: boolean }
  mode: string; stage: StageName; cycle: number; kind: UnitKind
  worktree: string | null; branch: string | null; base_branch: string
  evidence: EvidenceRecord[]; commits: CommitRecord[]; runs: RunRecord[]
  pr: PrRecord | null; timers: TimerRecord[]; answers: Record<string, string>
  created_at: string; updated_at: string
  reports?: Record<string, Report[]>
  reviews?: Record<number, ReviewVerdict>
  /** Batch siblings: other unit ids run in the same batch group. */
  siblings?: string[]
  claim?: { id?: string; email: string; name: string; agent: string; at: string; acknowledged: string[]; takeover_of: string | null } | null
  depends?: string[]
  /** True while the current stage's or a flow's latest report is blocked with questions not all answered. */
  awaiting_answer?: boolean
  /** Latest event per (email, agent). */
  last_activity?: { email: string; agent: string; at: string }[]
  history?: string[]
  /** Doc name to its store-relative file. */
  docs?: Record<string, string>
  created_by?: { email: string; name: string }
}

export function createState(
  init: Pick<UnitState, 'id' | 'repo' | 'tracked' | 'source' | 'mode' | 'base_branch'>,
  now: () => Date = () => new Date(),
): UnitState {
  const at = now().toISOString();
  return {
    schema: STATE_SCHEMA,
    id: init.id,
    repo: init.repo,
    tracked: init.tracked,
    source: { ...init.source },
    mode: init.mode,
    stage: 'define',
    cycle: 0,
    kind: 'unknown',
    worktree: null,
    branch: null,
    base_branch: init.base_branch,
    evidence: [],
    commits: [],
    runs: [],
    pr: null,
    timers: [],
    answers: {},
    created_at: at,
    updated_at: at,
  };
}
