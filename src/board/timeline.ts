import fs from 'node:fs';
import path from 'node:path';
import type { HarnessEvent } from '../store/events.js';
import { isSafeId, isSafeNamespace } from '../store/local.js';
import { eventsDir, readEvents } from '../store/log.js';
import { replayUnit } from '../store/replay.js';
import type { StageName } from '../store/state.js';
import { safeText } from '../text/safe.js';
import type { Card, Snapshot } from './snapshot.js';

/** One event in plain words, for the card's side panel (§7.6). */
export interface TimelineLine { at: string; who: string; text: string }

/** What `GET /api/unit/<ns>/<id>` returns. */
export interface UnitDetail {
  /** The unit's card from the snapshot; null for a done unit too old to have one. */
  card: Card | null;
  /** The replayed `history.note` lines, oldest first. */
  history: string[];
  /** Every event, newest first. */
  timeline: TimelineLine[];
}

// Every string here came from a teammate's event: cleaned and capped (safeText).
const MAX_NAME = 60;
const MAX_WORD = 60;
const MAX_NOTE = 300;
const MAX_LINES = 500;
const MAX_LIST = 3;

const VERDICTS: Record<string, string> = { ship: 'ship', needs_attention: 'needs changes', not_ready: 'not ready' };

/** "a, b, c and 2 more" from untrusted ids. */
function names(items: string[]): string {
  const shown = items.slice(0, MAX_LIST).map((s) => safeText(s, MAX_WORD));
  const rest = items.length - shown.length;
  if (rest > 0) return `${shown.join(', ')} and ${rest} more`;
  return shown.length <= 1 ? shown.join('') : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`;
}

/** What one event did, after the actor's name; `stage` is the unit's stage before it. */
function describe(ev: HarnessEvent, stage: StageName): string {
  const d = ev.data as Record<string, any>;
  switch (ev.type) {
    case 'unit.created':
      return 'started it';
    case 'claim.taken':
      if (d.takeover_of) return 'took it over';
      return Array.isArray(d.acknowledged) && d.acknowledged.length > 0 ? 'claimed it despite a warning' : 'claimed it';
    case 'claim.released':
      return d.reason === 'done' ? 'finished and released it' : 'released it';
    case 'activity':
      return 'worked on it';
    case 'stage.advanced':
      return d.to === stage ? `restarted ${safeText(String(d.to), MAX_WORD)}` : `moved it from ${stage} to ${safeText(String(d.to), MAX_WORD)}`;
    case 'report.recorded': {
      const r = d.report ?? {};
      const at = safeText(String(r.stage ?? stage), MAX_WORD);
      if (r.outcome === 'done') return `finished ${at}`;
      if (r.outcome === 'blocked') {
        const n = Array.isArray(r.questions) ? r.questions.length : 0;
        return n > 0 ? `asked ${n} question${n === 1 ? '' : 's'} in ${at}` : `reported ${at} blocked`;
      }
      return `reported ${at} failed`;
    }
    case 'evidence.recorded':
      return `recorded ${safeText(String(d.record?.kind ?? 'some'), MAX_WORD)} evidence`;
    case 'review.verdict':
      return `recorded a review verdict: ${VERDICTS[d.verdict] ?? safeText(String(d.verdict), MAX_WORD)}`;
    case 'run.recorded':
      return d.run?.exit === 0 ? 'ran a check that passed' : 'ran a check that failed';
    case 'commit.recorded':
      return `committed ${safeText(String(d.commit?.sha ?? ''), 12)}`.trimEnd();
    case 'pr.recorded':
      return typeof d.pr?.number === 'number' ? `opened pull request #${d.pr.number}` : 'opened a pull request';
    case 'pr.threads': {
      const n = Array.isArray(d.threads) ? d.threads.length : 0;
      return `updated ${n} review thread${n === 1 ? '' : 's'}`;
    }
    case 'answers.recorded': {
      const n = Object.keys(d.answers ?? {}).length;
      return `answered ${n} question${n === 1 ? '' : 's'}`;
    }
    case 'depends.set':
      return Array.isArray(d.on) && d.on.length > 0 ? `made it wait on ${names(d.on.map(String))}` : 'cleared what it waits on';
    case 'doc.written':
      return `wrote ${safeText(String(d.name ?? 'a doc'), MAX_WORD)}`;
    case 'field.set':
      return `changed its ${safeText(String(d.field ?? 'details'), MAX_WORD)}`;
    case 'history.note':
      return `noted: ${safeText(String(d.text ?? ''), MAX_NOTE)}`;
    default:
      return `recorded ${safeText(String(ev.type), MAX_WORD)}`;
  }
}

/** A person as the panel shows them: their name on the event, else the email's local part. */
function who(ev: HarnessEvent): string {
  return safeText(ev.actor.name ?? '', MAX_NAME) || safeText(ev.actor.email.split('@')[0] ?? '', MAX_NAME) || 'Someone';
}

/**
 * One unit's side panel: its card from `snapshot`, its replayed history lines and every event in plain words,
 * newest first. Null when ns or id breaks the store's rules (R46, R57; checked before any path is built), or the
 * unit has nothing to replay. Reads the local clone only, with one `git log` and one `git cat-file`.
 */
export function unitDetail(storeRoot: string, ns: string, id: string, snapshot: Snapshot): UnitDetail | null {
  if (!isSafeNamespace(ns) || !isSafeId(id)) return null;
  if (!fs.existsSync(path.join(storeRoot, '.git'))) return null;
  let events: HarnessEvent[];
  let history: string[];
  try {
    events = readEvents(storeRoot, eventsDir(storeRoot, ns, id)).events;
    const { state } = replayUnit(events, { repo: ns, unit: id });
    if (!state) return null;
    history = (state.history ?? []).slice(-MAX_LINES).map((h) => safeText(h, MAX_NOTE + 40));
  } catch {
    return null;
  }
  const timeline: TimelineLine[] = [];
  let stage: StageName = 'define';
  for (const ev of events) {
    if (ev.unit !== id || ev.repo !== ns) continue;
    timeline.push({ at: safeText(ev.at, 40), who: who(ev), text: `${who(ev)} ${describe(ev, stage)}` });
    if (ev.type === 'stage.advanced') stage = (ev.data as { to: StageName }).to;
  }
  timeline.reverse();
  return {
    card: snapshot.cards.find((c) => c.project === ns && c.id === id) ?? null,
    history,
    timeline: timeline.slice(0, MAX_LINES),
  };
}
