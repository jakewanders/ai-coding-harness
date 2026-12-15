import { registerRenderer, type BriefRenderer } from '../registry/stages.js';
import { REVIEW_COLUMNS } from '../review/columns.js';
import type { UnitState } from '../store/state.js';
import { safeText } from '../text/safe.js';
import { FLOW_CLAIM, FLOW_FINISH, claimCall, finishCalls } from './_shared.js';

/** A unit started for inspection. Any other does its own work, and a synthesis would replace its verdict (R49). */
const INSPECTION_ID = /^inspect-pr-\d+$/;
const PR_REF = '<pr url or #number>';
/** The pull's segment in a url path, on the usual code hosts. */
const PULL_PATH = /\/(?:pull|pulls|pull-requests|pullrequest|merge_requests)\/(\d{1,20})(?:\/|$)/i;
/** A ref that is only a number: `7`, `#7`, `PR #7`, `owner/repo#7`. */
const PULL_SHORT = /^(?:(?:pr[ -]?)?#?|[\w.-]+\/[\w.-]+#)(\d{1,20})$/i;

/** The pull number a ref names. A query or fragment never does: it can hold a comment's id or a line. */
function pullNumber(ref: string): string | undefined {
  return PULL_SHORT.exec(ref)?.[1] ?? PULL_PATH.exec(ref.split(/[?#]/)[0]!)?.[1];
}

function startCalls(ref = PR_REF, number = '<number>'): string[] {
  const id = `inspect-pr-${number}`;
  return [
    `unit start { "source": "pr", "ref": ${JSON.stringify(ref)}, "id": "${id}" }`,
    `unit brief { "id": "${id}", "stage": "inspect" }`,
  ];
}

/** The calls that inspect a unit's PR on a unit of its own, as far as the unit says which PR that is. */
function separateCalls(state: UnitState): string[] {
  const known = state.pr?.url ?? (state.source.kind === 'pr' ? state.source.ref : null);
  if (!known) return startCalls();
  const ref = safeText(known, 500);
  const recorded = state.pr?.number;
  const number = Number.isSafeInteger(recorded) && recorded! >= 0 ? String(recorded) : pullNumber(ref);
  return startCalls(ref, number);
}

export const render: BriefRenderer = (ctx) => {
  const id = ctx.state?.id ?? null;
  const lines = ['# inspect', '', 'Side-effect-free review of any pull request. This flow is read-only: it never commits, pushes, posts, or advances anything.', ''];
  if (!id) {
    lines.push('No unit named. Start one from the PR reference with the explicit id `inspect-pr-<number>`, or claim that unit with `unit claim` if it exists or is finished:', '', '```harness', ...startCalls(), '```');
    return lines.join('\n');
  }
  if (!INSPECTION_ID.test(id)) {
    lines.push(`Unit ${id} does its own work, so don't record or synthesize on it: that would replace its review verdict.`,
      'Start a separate unit from the PR with the explicit id `inspect-pr-<number>` and follow that unit\'s brief. If that unit exists and is finished, call `unit claim` on it instead.',
      '', '## Calls', '', '```harness', ...separateCalls(ctx.state!), '```');
    return lines.join('\n');
  }
  lines.push(`Unit ${id} (source: ${safeText(ctx.state?.source.ref ?? 'pr', 500)}).`, '', FLOW_CLAIM, '', '## Procedure', '',
    '1. Fetch the PR diff through the codehost role (or `vcs diff` if the branch is checked out) and read it against its description.',
    '2. Run the review columns read-only and record each as a `review_column`; that is the only evidence kind this flow records.',
    '3. Synthesize the verdict and report it to the user. Do not record impact, reach, pii or any other kind, and do not post to the PR.',
    '', '## Columns', '', ...REVIEW_COLUMNS.filter((c) => !c.requires).map((c) => `- ${c.id}: ${c.describe}`), '',
    FLOW_FINISH, '',
    '## Calls', '', '```harness', claimCall(id), `vcs diff { "id": "${id}" }`,
    `evidence record { "id": "${id}", "kind": "review_column", "payload": { "column": "criteria_forward", "findings": [] } }`,
    `evidence synthesize { "id": "${id}" }`,
    ...finishCalls(id, 'inspect', '<verdict and the top findings>'), '```');
  return lines.join('\n');
};

registerRenderer('inspect', render);
