import { z } from 'zod';
import type { Actor } from '../team/identity.js';
/** Version of the event file format. */
export declare const EVENT_SCHEMA = 1;
/** Every event type the team store accepts. */
export declare const EVENT_TYPES: readonly ['unit.created', 'claim.taken', 'claim.released', 'activity', 'stage.advanced', 'report.recorded', 'evidence.recorded', 'review.verdict', 'run.recorded', 'commit.recorded', 'pr.recorded', 'pr.threads', 'answers.recorded', 'depends.set', 'doc.written', 'field.set', 'history.note', 'ledger.added', 'ledger.updated'];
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
export declare const ActorSchema: z.ZodObject<{
    email: z.ZodString;
    name: z.ZodString;
    agent: z.ZodString;
    machine: z.ZodString;
}, z.core.$strip>;
/** Zod mirror of the LedgerEntry interface in ledger.ts. */
export declare const LedgerEntrySchema: z.ZodObject<{
    id: z.ZodString;
    repo: z.ZodString;
    kind: z.ZodEnum<{
        ask: "ask";
        landing: "landing";
    }>;
    text: z.ZodString;
    origin_unit: z.ZodNullable<z.ZodString>;
    created_at: z.ZodString;
    status: z.ZodEnum<{
        closed: "closed";
        open: "open";
        rechecked: "rechecked";
    }>;
    last_checked_unit: z.ZodOptional<z.ZodString>;
    notes: z.ZodOptional<z.ZodArray<z.ZodString>>;
    closed_reason: z.ZodOptional<z.ZodString>;
}, z.core.$strip>;
/** The data schema for each event type. */
export declare const EVENT_DATA_SCHEMAS: {
    'unit.created': z.ZodObject<{
        source: z.ZodObject<{
            kind: z.ZodEnum<{
                conversation: "conversation";
                file: "file";
                pr: "pr";
                text: "text";
                ticket: "ticket";
                url: "url";
            }>;
            ref: z.ZodNullable<z.ZodString>;
            pinned: z.ZodBoolean;
        }, z.core.$strip>;
        mode: z.ZodString;
        base_branch: z.ZodString;
        tracked: z.ZodBoolean;
        kind: z.ZodEnum<{
            bug: "bug";
            chore: "chore";
            feature: "feature";
            unknown: "unknown";
        }>;
    }, z.core.$strip>;
    'claim.taken': z.ZodObject<{
        acknowledged: z.ZodArray<z.ZodString>;
        takeover_of: z.ZodNullable<z.ZodString>;
    }, z.core.$strip>;
    'claim.released': z.ZodObject<{
        reason: z.ZodEnum<{
            done: "done";
            manual: "manual";
        }>;
    }, z.core.$strip>;
    activity: z.ZodObject<{}, z.core.$loose>;
    'stage.advanced': z.ZodObject<{
        to: z.ZodEnum<{
            build: "build";
            define: "define";
            pr: "pr";
            review: "review";
            walkthrough: "walkthrough";
            wrap_up: "wrap_up";
        }>;
    }, z.core.$strip>;
    'report.recorded': z.ZodObject<{
        report: z.ZodObject<{
            stage: z.ZodString;
            cycle: z.ZodNumber;
            outcome: z.ZodEnum<{
                blocked: "blocked";
                done: "done";
                failed: "failed";
            }>;
            summary: z.ZodString;
            questions: z.ZodArray<z.ZodString>;
            verdict: z.ZodOptional<z.ZodEnum<{
                needs_attention: "needs_attention";
                not_ready: "not_ready";
                ship: "ship";
            }>>;
            artifacts: z.ZodRecord<z.ZodString, z.ZodString>;
            at: z.ZodString;
            late: z.ZodOptional<z.ZodBoolean>;
        }, z.core.$strip>;
    }, z.core.$strip>;
    'evidence.recorded': z.ZodObject<{
        record: z.ZodObject<{
            kind: z.ZodEnum<{
                browser_findings: "browser_findings";
                claims: "claims";
                criteria_validation: "criteria_validation";
                defect_repro: "defect_repro";
                pii: "pii";
                review_column: "review_column";
                screen_verdict: "screen_verdict";
                self_critique: "self_critique";
                waiver: "waiver";
            }>;
            cycle: z.ZodNumber;
            recorded_at: z.ZodString;
            payload: z.ZodUnknown;
        }, z.core.$strip>;
    }, z.core.$strip>;
    'review.verdict': z.ZodObject<{
        cycle: z.ZodNumber;
        verdict: z.ZodEnum<{
            needs_attention: "needs_attention";
            not_ready: "not_ready";
            ship: "ship";
        }>;
    }, z.core.$strip>;
    'run.recorded': z.ZodObject<{
        run: z.ZodObject<{
            id: z.ZodString;
            command: z.ZodString;
            exit: z.ZodNumber;
            summary: z.ZodString;
            log: z.ZodString;
            started_at: z.ZodString;
            ended_at: z.ZodString;
            cycle: z.ZodOptional<z.ZodNumber>;
        }, z.core.$strip>;
    }, z.core.$strip>;
    'commit.recorded': z.ZodObject<{
        commit: z.ZodObject<{
            sha: z.ZodString;
            message: z.ZodString;
            at: z.ZodString;
            cycle: z.ZodNumber;
            files: z.ZodOptional<z.ZodArray<z.ZodString>>;
        }, z.core.$strip>;
    }, z.core.$strip>;
    'pr.recorded': z.ZodObject<{
        pr: z.ZodObject<{
            url: z.ZodString;
            number: z.ZodNullable<z.ZodNumber>;
            base: z.ZodString;
            head: z.ZodString;
            opened_at: z.ZodString;
            threads: z.ZodArray<z.ZodObject<{
                id: z.ZodString;
                author: z.ZodString;
                body: z.ZodString;
                path: z.ZodOptional<z.ZodString>;
                line: z.ZodOptional<z.ZodNumber>;
                resolved: z.ZodBoolean;
            }, z.core.$strip>>;
        }, z.core.$strip>;
    }, z.core.$strip>;
    'pr.threads': z.ZodObject<{
        threads: z.ZodArray<z.ZodObject<{
            id: z.ZodString;
            author: z.ZodString;
            body: z.ZodString;
            path: z.ZodOptional<z.ZodString>;
            line: z.ZodOptional<z.ZodNumber>;
            resolved: z.ZodBoolean;
        }, z.core.$strip>>;
    }, z.core.$strip>;
    'answers.recorded': z.ZodObject<{
        answers: z.ZodRecord<z.ZodString, z.ZodString>;
    }, z.core.$strip>;
    /** `acknowledged`: the warning codes the user accepted for unfinished new dependencies (R62). */
    'depends.set': z.ZodObject<{
        on: z.ZodArray<z.ZodString>;
        acknowledged: z.ZodOptional<z.ZodArray<z.ZodString>>;
    }, z.core.$strip>;
    'doc.written': z.ZodObject<{
        name: z.ZodString;
        file: z.ZodString;
    }, z.core.$strip>;
    'field.set': z.ZodDiscriminatedUnion<[z.ZodObject<{
        field: z.ZodLiteral<"kind">;
        value: z.ZodEnum<{
            bug: "bug";
            chore: "chore";
            feature: "feature";
            unknown: "unknown";
        }>;
    }, z.core.$strip>, z.ZodObject<{
        field: z.ZodLiteral<"branch">;
        value: z.ZodNullable<z.ZodString>;
    }, z.core.$strip>, z.ZodObject<{
        field: z.ZodLiteral<"source">;
        value: z.ZodObject<{
            kind: z.ZodEnum<{
                conversation: "conversation";
                file: "file";
                pr: "pr";
                text: "text";
                ticket: "ticket";
                url: "url";
            }>;
            ref: z.ZodNullable<z.ZodString>;
            pinned: z.ZodBoolean;
        }, z.core.$strip>;
    }, z.core.$strip>, z.ZodObject<{
        field: z.ZodLiteral<"siblings">;
        value: z.ZodArray<z.ZodString>;
    }, z.core.$strip>, z.ZodObject<{
        field: z.ZodLiteral<"mode">;
        value: z.ZodString;
    }, z.core.$strip>], "field">;
    'history.note': z.ZodObject<{
        text: z.ZodString;
    }, z.core.$strip>;
    'ledger.added': z.ZodObject<{
        entry: z.ZodObject<{
            id: z.ZodString;
            repo: z.ZodString;
            kind: z.ZodEnum<{
                ask: "ask";
                landing: "landing";
            }>;
            text: z.ZodString;
            origin_unit: z.ZodNullable<z.ZodString>;
            created_at: z.ZodString;
            status: z.ZodEnum<{
                closed: "closed";
                open: "open";
                rechecked: "rechecked";
            }>;
            last_checked_unit: z.ZodOptional<z.ZodString>;
            notes: z.ZodOptional<z.ZodArray<z.ZodString>>;
            closed_reason: z.ZodOptional<z.ZodString>;
        }, z.core.$strip>;
    }, z.core.$strip>;
    'ledger.updated': z.ZodObject<{
        patch: z.ZodObject<{
            status: z.ZodOptional<z.ZodEnum<{
                closed: "closed";
                open: "open";
                rechecked: "rechecked";
            }>>;
            notes: z.ZodOptional<z.ZodArray<z.ZodString>>;
            closed_reason: z.ZodOptional<z.ZodString>;
            last_checked_unit: z.ZodOptional<z.ZodString>;
        }, z.core.$strip>;
    }, z.core.$strip>;
};
/** The validated data shape for one event type. */
export type EventData<T extends EventType> = z.infer<(typeof EVENT_DATA_SCHEMAS)[T]>;
/** Validates a whole event file: envelope, per-type data, and the unit/ledger addressing rule. */
export declare const EventSchema: z.ZodType<HarnessEvent>;
/**
 * Whether `file` is where a version of doc `name` of unit `unit` in namespace `repo` lives (R57):
 * `<repo>/units/<unit>/docs/<name>/<one file name>`. Anything else, such as the store's `.git` or another unit's
 * docs, is refused by replay and by both doc readers.
 */
export declare function isOwnDocFile(repo: string, unit: string, name: string, file: string): boolean;
/** Sortable event id: UTC timestamp, short hash of the actor email, 4 random hex chars. */
export declare function newEventId(at: Date, actor: Actor, rand?: () => string): string;
/** Ledger entry id: `L-` plus 6 Crockford base32 characters. */
export declare function newLedgerId(rand?: () => string): string;
