import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { openQuestions } from '../conductor/questions.js';
import { DEFAULTS } from '../config/defaults.js';
import { git } from '../git/exec.js';
import { isSafeId, isSafeNamespace } from '../store/local.js';
import { TEAM_FILE, readLedgerEvents, readNamespaceEvents, storeHead, trackedFiles } from '../store/log.js';
import { replayUnit } from '../store/replay.js';
import { storeEnv } from '../store/repo.js';
import { STAGE_NAMES } from '../store/schema.js';
import type { HarnessEvent } from '../store/events.js';
import type { ReviewVerdict, StageName, UnitState } from '../store/state.js';
import { readSharedDocPrefix } from '../store/workdir.js';
import { list } from '../team/check.js';
import { STATUS_ORDER, claimActivityAt, deriveStatus, type UnitStatus } from '../team/claims.js';
import { lastPullAt, pendingUnits, syncRefusal } from '../team/sync.js';
import { safeText } from '../text/safe.js';

export interface Card {
  id: string; project: string; title: string; status: UnitStatus; stage: StageName; stageIndex: number; cycle: number
  owner: { email: string; name: string } | null; lastActivityAt: string | null; signal: string | null; acknowledged: string[]; unsynced: boolean
  /** On a done card, who ended the claim: the last release or wrap_up done report, else the holder (R87). Else null. */
  finishedBy: { email: string; name: string } | null
}

export interface Snapshot {
  team: string | null; syncedAt: string | null; syncError: string | null; intervalSeconds: number
  /** Done cards older than this many days are left out (they still count); null when every done unit has a card (R87, R88). */
  doneDays: number | null
  projects: Array<{ ns: string; counts: Record<UnitStatus, number> }>; cards: Card[]; people: Array<{ email: string; name: string }>; skipped: number
}

export interface SnapshotOptions {
  now: Date;
  staleMinutes: number;
  /** Done cards older than this many days are left out (they still count). Default 14; null keeps every done card. */
  doneDays?: number | null;
  /** How often the server pulls the team repo. Default `team.poll_seconds`'s default. */
  intervalSeconds?: number;
}

const DONE_DAYS = 14;
const MS_PER_DAY = 86_400_000;
// Every string that came from a teammate's event or doc is cleaned and capped (safeText) to one of these.
const MAX_TITLE = 120;
const MAX_NAME = 60;
const MAX_EMAIL = 254;
const MAX_TEAM = 60;
const MAX_ACK = 40;
const MAX_ACKS = 10;
const MAX_SYNC_ERROR = 500;
/** How much of requirement.md the title is looked for in: its start, so a huge doc costs no more than a small one. */
const TITLE_PREFIX_BYTES = 64 * 1024;
/** Most dependency ids a "Waits on" signal names before "and N more". */
const WAITS_SHOWN = 3;

const VERDICT_WORDS: Record<ReviewVerdict, string> = {
  ship: 'Review says ship',
  needs_attention: 'Review wants changes',
  not_ready: 'Review says not ready',
};

/** `<ns>/units/<id>/events/<file>.json` or `<ns>/ledger/<id>/events/<file>.json`, matched from the right. */
const EVENT_FILE = /^(.+)\/(units|ledger)\/[^/]+\/events\/[^/]+\.json$/;

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const zeroCounts = (): Record<UnitStatus, number> =>
  Object.fromEntries(STATUS_ORDER.map((s) => [s, 0])) as Record<UnitStatus, number>;

/** A timestamp no later than now (R23): a future one is a skewed clock. Null when it cannot be read. */
function clampedMs(at: string | undefined, now: Date): number | null {
  const t = at === undefined ? NaN : Date.parse(at);
  return Number.isNaN(t) ? null : Math.min(t, now.getTime());
}

/**
 * The board's snapshot of the whole team store (§7.6): one card per unit with its derived status (§7.4), owner,
 * title and most important signal; per-project counts; and the people who own cards. Reads the local clone only:
 * one `git ls-tree` for the namespaces, then per namespace one `git log` and one `git cat-file` for its units (R26)
 * and the same for its ledger (only to count skips), plus a few local ref reads for sync state. No network, nothing
 * written. Done units older than `doneDays` count in `counts` but get no card (R86: the page says how many are hidden).
 */
export function buildSnapshot(storeRoot: string, opts: SnapshotOptions): Snapshot {
  const { now, staleMinutes } = opts;
  const snapshot: Snapshot = {
    team: null,
    syncedAt: null,
    syncError: null,
    intervalSeconds: opts.intervalSeconds ?? DEFAULTS.team!.poll_seconds!,
    doneDays: opts.doneDays === undefined ? DONE_DAYS : opts.doneDays,
    projects: [],
    cards: [],
    people: [],
    skipped: 0,
  };
  if (!fs.existsSync(path.join(storeRoot, '.git'))) return snapshot;
  const tip = storeHead(storeRoot);
  snapshot.team = teamName(storeRoot, tip);
  const pulled = lastPullAt(storeRoot); // the last successful pull, as the server reports it; never a failed attempt
  snapshot.syncedAt = pulled === null ? null : new Date(pulled).toISOString();
  const refusal = syncRefusal(storeRoot);
  snapshot.syncError = refusal ? safeText(`Sync stopped: ${refusal}`, MAX_SYNC_ERROR) : null;
  if (tip === null) return snapshot;

  const pending = pendingUnits(storeRoot);
  const names = new Map<string, { name: string; at: number }>();
  const cutoff = snapshot.doneDays === null ? -Infinity : now.getTime() - snapshot.doneDays * MS_PER_DAY;

  for (const ns of namespaces(storeRoot, snapshot)) {
    snapshot.skipped += readLedgerEvents(storeRoot, ns).skipped.length;
    const states = new Map<string, UnitState>();
    const events = new Map<string, HarnessEvent[]>();
    for (const [id, read] of readNamespaceEvents(storeRoot, ns)) {
      snapshot.skipped += read.skipped.length;
      if (!isSafeId(id)) {
        snapshot.skipped += read.events.length;
        continue;
      }
      for (const ev of read.events) notePerson(names, ev.actor.email, ev.actor.name, clampedMs(ev.at, now) ?? 0);
      try {
        const { state, skipped } = replayUnit(read.events, { repo: ns, unit: id });
        snapshot.skipped += skipped.length;
        if (state) states.set(id, state);
        events.set(id, read.events);
      } catch {
        snapshot.skipped += read.events.length;
      }
    }
    if (states.size === 0) continue;
    const counts = zeroCounts();
    for (const [id, state] of states) {
      const status = deriveStatus(state, states, now, staleMinutes);
      counts[status]++;
      if (status === 'done' && (finishedAt(state, now) ?? now.getTime()) < cutoff) continue;
      const card = cardFor(storeRoot, ns, id, state, status, states, pending, now, staleMinutes);
      if (status === 'done') {
        const email = state.claim?.email ?? finisherOf(events.get(id) ?? [], ns, id);
        if (email !== null) card.finishedBy = { email, name: '' };
      }
      snapshot.cards.push(card);
    }
    snapshot.projects.push({ ns, counts });
  }

  snapshot.projects.sort((a, b) => byText(a.ns, b.ns));
  snapshot.cards.sort((a, b) => byText(a.project, b.project) || STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || byText(a.id, b.id));
  const people = new Map<string, string>();
  for (const card of snapshot.cards) {
    for (const who of [card.owner, card.finishedBy]) {
      if (!who) continue;
      who.name = personName(names, who.email);
      people.set(who.email, who.name);
    }
  }
  snapshot.people = [...people].map(([email, name]) => ({ email, name })).sort((a, b) => byText(a.name, b.name) || byText(a.email, b.email));
  for (const card of snapshot.cards) {
    if (card.owner) card.owner.email = safeText(card.owner.email, MAX_EMAIL);
    if (card.finishedBy) card.finishedBy.email = safeText(card.finishedBy.email, MAX_EMAIL);
  }
  for (const p of snapshot.people) p.email = safeText(p.email, MAX_EMAIL);
  return snapshot;
}

/**
 * Every namespace with a unit or ledger event file at the store's tip, from one `git ls-tree`. A namespace that is not safe
 * is left out, and its event files count as skipped.
 */
function namespaces(storeRoot: string, snapshot: Snapshot): string[] {
  const found = new Set<string>();
  for (const file of trackedFiles(storeRoot)) {
    const ns = EVENT_FILE.exec(file)?.[1];
    if (ns === undefined) continue;
    if (isSafeNamespace(ns)) found.add(ns);
    else snapshot.skipped++;
  }
  return [...found].sort(byText);
}

/** The team's name from harness-team.yaml at the store's tip, or null. */
function teamName(storeRoot: string, tip: string | null): string | null {
  if (tip === null) return null;
  const r = git(['cat-file', 'blob', `${tip}:${TEAM_FILE}`], storeRoot, storeEnv());
  if (!r.ok) return null;
  try {
    const name = (parseYaml(r.stdout) as { name?: unknown } | null)?.name;
    return typeof name === 'string' ? safeText(name, MAX_TEAM) || null : null;
  } catch {
    return null;
  }
}

/** Remember the latest name seen for an email; on a tie the later read wins. */
function notePerson(names: Map<string, { name: string; at: number }>, email: string, name: string, at: number): void {
  const seen = names.get(email);
  if (!seen || at >= seen.at) names.set(email, { name, at });
}

/** A person's name as the board shows it: the latest `actor.name`, else the email's local part (§7.6). */
function personName(names: Map<string, { name: string; at: number }>, email: string): string {
  return safeText(names.get(email)?.name ?? '', MAX_NAME) || safeText(email.split('@')[0] ?? '', MAX_NAME) || 'someone';
}

/**
 * Who ended a released unit's claim (R87): the holder just before the last release that replay honoured (one that
 * cleared a claim; a stray release from someone else ends nothing). Without one, whoever reported wrap_up done.
 * Replays a prefix of the unit's events at most twice per release tried, and only for done cards with no holder.
 */
function finisherOf(events: HarnessEvent[], ns: string, id: string): string | null {
  const at = { repo: ns, unit: id };
  const holderAfter = (n: number): string | null => {
    try {
      return replayUnit(events.slice(0, n), at).state?.claim?.email ?? null;
    } catch {
      return null;
    }
  };
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i]!.type !== 'claim.released') continue;
    const before = holderAfter(i);
    if (before !== null && holderAfter(i + 1) === null) return before;
  }
  for (let i = events.length - 1; i >= 0; i--) {
    const report = events[i]!.type === 'report.recorded' ? (events[i]!.data as { report?: { stage?: unknown; outcome?: unknown } }).report : undefined;
    if (report?.stage === 'wrap_up' && report.outcome === 'done') return events[i]!.actor.email;
  }
  return null;
}

/** When a done unit finished: its latest done report (wrap_up, or a finished flow's), clamped to now. */
function finishedAt(state: UnitState, now: Date): number | null {
  let latest: number | null = null;
  for (const reports of Object.values(state.reports ?? {})) {
    const last = reports.at(-1);
    if (last?.outcome !== 'done') continue;
    const t = clampedMs(last.at, now);
    if (t !== null && (latest === null || t > latest)) latest = t;
  }
  return latest ?? clampedMs(state.updated_at, now);
}

function cardFor(
  storeRoot: string,
  ns: string,
  id: string,
  state: UnitState,
  status: UnitStatus,
  states: Map<string, UnitState>,
  pending: Set<string>,
  now: Date,
  staleMinutes: number,
): Card {
  const claim = state.claim ?? null;
  const unsynced = pending.has(`${ns}/units/${id}`);
  return {
    id,
    project: ns,
    title: titleOf(storeRoot, state, id),
    status,
    stage: state.stage,
    stageIndex: STAGE_NAMES.indexOf(state.stage),
    cycle: state.cycle,
    // The name is filled in once every event is read; the email is capped after it is used as a key.
    owner: claim ? { email: claim.email, name: '' } : null,
    lastActivityAt: activityAt(state, now),
    signal: signalOf(state, status, states, unsynced, now, staleMinutes),
    acknowledged: (claim?.acknowledged ?? []).slice(0, MAX_ACKS).map((a) => safeText(a, MAX_ACK)),
    unsynced,
    finishedBy: null,
  };
}

/**
 * The first `# ` heading outside fenced code blocks in the start of the latest requirement.md, read through the safe
 * doc reader (own docs only, no symlinks: R57, R69), else the source ref, else the id. Cleaned and capped.
 */
function titleOf(storeRoot: string, state: UnitState, id: string): string {
  const requirement = readSharedDocPrefix(storeRoot, state, 'requirement.md', TITLE_PREFIX_BYTES);
  const heading = requirement === null ? undefined : firstHeading(requirement);
  return safeText(heading ?? '', MAX_TITLE) || safeText(state.source.ref ?? '', MAX_TITLE) || id;
}

/** The text of the first `# ` line not inside a ``` or ~~~ fence (CommonMark: a fence closes on its own kind, at least as long). */
function firstHeading(markdown: string): string | undefined {
  let fence: string | null = null;
  for (const line of markdown.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence !== null) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length && line.trim() === marker) fence = null;
      continue;
    }
    if (marker) {
      fence = marker;
      continue;
    }
    const heading = /^# (.+)$/.exec(line)?.[1];
    if (heading !== undefined) return heading;
  }
  return undefined;
}

/**
 * When the owner was last active, by the rule staleness uses (claimActivityAt, R23 amended): a skewed future time
 * is not trusted, so a stale card never reads "active just now". Without an owner, anyone's latest trusted time.
 */
function activityAt(state: UnitState, now: Date): string | null {
  let t: number | null;
  if (state.claim) {
    t = claimActivityAt(state, now);
  } else {
    t = null;
    for (const a of state.last_activity ?? []) {
      const at = Date.parse(a.at);
      if (!Number.isNaN(at) && at <= now.getTime() && (t === null || at > t)) t = at;
    }
  }
  return t === null ? null : new Date(t).toISOString();
}

/**
 * The one signal that matters most: open questions, then unfinished dependencies, then the latest verdict, then
 * sync. A done unit waits on nothing, so it never shows a question or dependency signal.
 */
function signalOf(
  state: UnitState,
  status: UnitStatus,
  states: Map<string, UnitState>,
  unsynced: boolean,
  now: Date,
  staleMinutes: number,
): string | null {
  const done = status === 'done';
  if (!done && state.awaiting_answer) {
    const n = Math.max(1, openQuestions(state).length);
    return `${n} question${n === 1 ? '' : 's'}`;
  }
  const waits = done ? [] : (state.depends ?? []).filter((dep) => {
    const other = dep === state.id ? undefined : states.get(dep);
    return !other || deriveStatus(other, states, now, staleMinutes) !== 'done';
  });
  if (waits.length > 0) return `Waits on ${list(waits.map((dep) => safeText(dep)), WAITS_SHOWN)}`;
  const verdict = latestVerdict(state);
  if (verdict) return VERDICT_WORDS[verdict];
  return unsynced ? 'Not synced yet' : null;
}

/** The verdict of the highest review cycle, or undefined. */
function latestVerdict(state: UnitState): ReviewVerdict | undefined {
  const cycles = Object.keys(state.reviews ?? {}).map(Number).filter(Number.isFinite);
  if (cycles.length === 0) return undefined;
  return state.reviews![Math.max(...cycles)];
}
