import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { Actor } from '../team/identity.js';
import { isSafeId, isSafeNamespace } from './local.js';
import {
  CommitRecordSchema,
  EvidenceRecordSchema,
  PrRecordSchema,
  REVIEW_VERDICTS,
  ReportSchema,
  RunRecordSchema,
  SOURCE_KINDS,
  STAGE_NAMES,
  ThreadSchema,
  UNIT_KINDS,
} from './schema.js';

/** Version of the event file format. */
export const EVENT_SCHEMA = 1;

/** Every event type the team store accepts. */
export const EVENT_TYPES = [
  'unit.created', 'claim.taken', 'claim.released', 'activity', 'stage.advanced', 'report.recorded',
  'evidence.recorded', 'review.verdict', 'run.recorded', 'commit.recorded', 'pr.recorded', 'pr.threads',
  'answers.recorded', 'depends.set', 'doc.written', 'field.set', 'history.note', 'ledger.added', 'ledger.updated',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/** One append-only team event as stored on disk. */
export interface HarnessEvent {
  schema: 1;
  id: string;
  repo: string;
  unit: string | null;
  ledger?: string;
  type: EventType;
  at: string;
  actor: Actor;
  data: unknown;
}

/** What a caller supplies; the log fills in id, repo, unit, at and actor. */
export type EventDraft = Pick<HarnessEvent, 'type' | 'data'>;

/** Zod mirror of the Actor interface. */
export const ActorSchema = z.object({
  email: z.string().min(1),
  name: z.string(),
  agent: z.string(),
  machine: z.string(),
});

/** Zod mirror of the LedgerEntry interface in ledger.ts. */
export const LedgerEntrySchema = z.object({
  id: z.string(),
  repo: z.string(),
  kind: z.enum(['ask', 'landing']),
  text: z.string(),
  origin_unit: z.string().nullable(),
  created_at: z.string(),
  status: z.enum(['open', 'rechecked', 'closed']),
  last_checked_unit: z.string().optional(),
  notes: z.array(z.string()).optional(),
  closed_reason: z.string().optional(),
});

const SourceSchema = z.object({ kind: z.enum(SOURCE_KINDS), ref: z.string().nullable(), pinned: z.boolean() });

const FieldSetSchema = z.discriminatedUnion('field', [
  z.object({ field: z.literal('kind'), value: z.enum(UNIT_KINDS) }),
  z.object({ field: z.literal('branch'), value: z.string().nullable() }),
  z.object({ field: z.literal('source'), value: SourceSchema }),
  z.object({ field: z.literal('siblings'), value: z.array(z.string()) }),
  z.object({ field: z.literal('mode'), value: z.string().min(1) }),
]);

const LedgerPatchSchema = z
  .object({
    status: z.enum(['open', 'rechecked', 'closed']),
    notes: z.array(z.string()),
    closed_reason: z.string(),
    last_checked_unit: z.string(),
  })
  .partial()
  .refine((p) => Object.values(p).some((v) => v !== undefined), 'patch must have at least one key');

/** The data schema for each event type. */
export const EVENT_DATA_SCHEMAS = {
  'unit.created': z.object({
    source: SourceSchema,
    mode: z.string().min(1),
    base_branch: z.string().min(1),
    tracked: z.boolean(),
    kind: z.enum(UNIT_KINDS),
  }),
  'claim.taken': z.object({ acknowledged: z.array(z.string()), takeover_of: z.string().nullable() }),
  'claim.released': z.object({ reason: z.enum(['manual', 'done']) }),
  activity: z.object({}).passthrough(),
  'stage.advanced': z.object({ to: z.enum(STAGE_NAMES) }),
  'report.recorded': z.object({ report: ReportSchema }),
  'evidence.recorded': z.object({ record: EvidenceRecordSchema }),
  'review.verdict': z.object({ cycle: z.number().int().nonnegative(), verdict: z.enum(REVIEW_VERDICTS) }),
  'run.recorded': z.object({ run: RunRecordSchema }),
  'commit.recorded': z.object({ commit: CommitRecordSchema }),
  'pr.recorded': z.object({ pr: PrRecordSchema }),
  'pr.threads': z.object({ threads: z.array(ThreadSchema) }),
  'answers.recorded': z.object({ answers: z.record(z.string(), z.string()) }),
  /** `acknowledged`: the warning codes the user accepted for unfinished new dependencies (R62). */
  'depends.set': z.object({ on: z.array(z.string()), acknowledged: z.array(z.string()).optional() }),
  'doc.written': z.object({
    name: z.string().min(1),
    // Store-relative POSIX path: no traversal, no absolute paths, no odd characters.
    file: z.string().min(1).regex(/^[A-Za-z0-9._/-]+$/).refine(
      (f) => !f.startsWith('/') && f.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..'),
      'file must be a relative path without . or .. segments',
    ),
  }),
  'field.set': FieldSetSchema,
  'history.note': z.object({ text: z.string() }),
  'ledger.added': z.object({ entry: LedgerEntrySchema }),
  'ledger.updated': z.object({ patch: LedgerPatchSchema }),
} satisfies Record<EventType, z.ZodType>;

/** The validated data shape for one event type. */
export type EventData<T extends EventType> = z.infer<(typeof EVENT_DATA_SCHEMAS)[T]>;

const envelope = {
  schema: z.literal(EVENT_SCHEMA),
  id: z.string().regex(/^\d{8}T\d{9}Z-[0-9a-f]{6}-[0-9a-f]{4}$/),
  // A store path (R69): the event's own files and docs live under it.
  repo: z.string().min(1).refine(isSafeNamespace, 'repo is not a safe namespace'),
  unit: z.string().nullable(),
  ledger: z.string().optional(),
  at: z.iso.datetime(),
  actor: ActorSchema,
};

const variants = EVENT_TYPES.map((type) =>
  z.object({ ...envelope, type: z.literal(type), data: EVENT_DATA_SCHEMAS[type] }),
) as unknown as [z.ZodObject, ...z.ZodObject[]];

const LEDGER_TYPES: readonly string[] = ['ledger.added', 'ledger.updated'];

/** Validates a whole event file: envelope, per-type data, and the unit/ledger addressing rule. */
export const EventSchema = z
  .discriminatedUnion('type', variants)
  .superRefine((ev, ctx) => {
    const e = ev as unknown as HarnessEvent;
    if (LEDGER_TYPES.includes(e.type)) {
      if (!e.ledger || e.unit !== null) {
        ctx.addIssue({ code: 'custom', message: `${e.type} needs a non-empty ledger id and unit null` });
      }
    } else if (!e.unit || e.ledger !== undefined) {
      ctx.addIssue({ code: 'custom', message: `${e.type} needs a non-empty unit and no ledger id` });
    }
    if (e.unit !== null && e.unit !== undefined && !isSafeId(e.unit)) ctx.addIssue({ code: 'custom', message: 'unit is not a safe id' });
    if (e.ledger !== undefined && !isSafeId(e.ledger)) ctx.addIssue({ code: 'custom', message: 'ledger is not a safe id' });
  }) as unknown as z.ZodType<HarnessEvent>;

const FILE_SEGMENT = /^(?!\.)[A-Za-z0-9._-]+$/;

/**
 * Whether `file` is where a version of doc `name` of unit `unit` in namespace `repo` lives (R57):
 * `<repo>/units/<unit>/docs/<name>/<one file name>`. Anything else, such as the store's `.git` or another unit's
 * docs, is refused by replay and by both doc readers.
 */
export function isOwnDocFile(repo: string, unit: string, name: string, file: string): boolean {
  if (!isSafeNamespace(repo) || !isSafeId(unit) || !name.split('/').every((seg) => FILE_SEGMENT.test(seg))) return false;
  const prefix = `${repo}/units/${unit}/docs/${name}/`;
  return file.startsWith(prefix) && FILE_SEGMENT.test(file.slice(prefix.length));
}

const pad = (n: number, w: number): string => String(n).padStart(w, '0');

/** Sortable event id: UTC timestamp, short hash of the actor email, 4 random hex chars. */
export function newEventId(at: Date, actor: Actor, rand: () => string = () => randomBytes(2).toString('hex')): string {
  const ts =
    `${pad(at.getUTCFullYear(), 4)}${pad(at.getUTCMonth() + 1, 2)}${pad(at.getUTCDate(), 2)}` +
    `T${pad(at.getUTCHours(), 2)}${pad(at.getUTCMinutes(), 2)}${pad(at.getUTCSeconds(), 2)}${pad(at.getUTCMilliseconds(), 3)}Z`;
  const who = createHash('sha256').update(actor.email).digest('hex').slice(0, 6);
  return `${ts}-${who}-${rand()}`;
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Ledger entry id: `L-` plus 6 Crockford base32 characters. */
export function newLedgerId(rand?: () => string): string {
  if (rand) return `L-${rand()}`;
  const bytes = randomBytes(6);
  let out = '';
  for (const b of bytes) out += CROCKFORD[b % 32];
  return `L-${out}`;
}
