import { own } from '../store/own.js';
import { questionText } from '../text/safe.js';
// Which questions are open (R39, R44). Free of runtime imports from the registry: replay and the store's claim
// checks read it too.
/** The standalone flows that report beside the core stages, whatever stage the unit is at. */
export const REPORT_FLOWS = ['inspect', 'screen', 'aftercare', 'respond'];
/**
 * A core stage's reports that count for routing in the current cycle. A late build report (R61) is left out: a retry
 * build after review runs on the same cycle and must not read the earlier stint's report as its own.
 */
export function stageReports(state, stage) {
    return (own(state.reports, stage) ?? []).filter((r) => r.cycle === state.cycle && !r.late);
}
/** A report's questions still unanswered. Answers count only when recorded after that report. */
export function unanswered(report) {
    if (report?.outcome !== 'blocked')
        return [];
    const answered = new Set(report.answered ?? []);
    return report.questions.filter((q) => !answered.has(q));
}
/** The report whose questions count for `stage`: a flow's latest, or a core stage's latest in the current cycle. */
function latestReport(state, stage) {
    const reports = own(state.reports, stage) ?? [];
    return REPORT_FLOWS.includes(stage) ? reports.at(-1) : stageReports(state, stage).at(-1);
}
/** The questions waiting on the owner: the current stage's, and each flow's. */
export function openQuestions(state, stages = [state.stage, ...REPORT_FLOWS]) {
    return stages.flatMap((stage) => unanswered(latestReport(state, stage)));
}
/** The reports with `answers` marked on the open questions they answer. */
export function markAnswered(state, answers) {
    let reports = state.reports;
    const given = new Set(Object.keys(answers).map(questionText));
    for (const stage of [state.stage, ...REPORT_FLOWS]) {
        const latest = latestReport(state, stage);
        const now = unanswered(latest).filter((q) => given.has(questionText(q)));
        if (!latest || !now.length)
            continue;
        const marked = { ...latest, answered: [...(latest.answered ?? []), ...now] };
        reports = { ...reports, [stage]: own(reports, stage).map((r) => (r === latest ? marked : r)) };
    }
    return reports;
}
