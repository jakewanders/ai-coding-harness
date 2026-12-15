import type { Report, UnitState } from '../store/state.js';
/** The standalone flows that report beside the core stages, whatever stage the unit is at. */
export declare const REPORT_FLOWS: readonly string[];
/**
 * A core stage's reports that count for routing in the current cycle. A late build report (R61) is left out: a retry
 * build after review runs on the same cycle and must not read the earlier stint's report as its own.
 */
export declare function stageReports(state: UnitState, stage: string): Report[];
/** A report's questions still unanswered. Answers count only when recorded after that report. */
export declare function unanswered(report: Report | undefined): string[];
/** The questions waiting on the owner: the current stage's, and each flow's. */
export declare function openQuestions(state: UnitState, stages?: readonly string[]): string[];
/** The reports with `answers` marked on the open questions they answer. */
export declare function markAnswered(state: UnitState, answers: Record<string, string>): UnitState['reports'];
