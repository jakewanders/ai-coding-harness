/** Claim and finish wording shared by the standalone flows that report on a unit. */
export const FLOW_CLAIM =
  'Claim: the flow writes, so it needs the claim. Starting a new unit claims it; for one that exists or is finished, call `unit claim` first (it changes nothing when you already hold it).';

export const FLOW_FINISH =
  'Finish with the flow report, then call `unit release` if you claimed the unit for this flow. If you report blocked with questions, keep the claim until the user has answered (only the owner can), then report again and release.';

export function claimCall(id: string): string {
  return `unit claim { "id": "${id}" }`;
}

export function finishCalls(id: string, flow: string, summary: string): string[] {
  return [
    `unit report { "id": "${id}", "stage": "${flow}", "outcome": "done", "summary": "${summary}" }`,
    `unit release { "id": "${id}" }`,
  ];
}
