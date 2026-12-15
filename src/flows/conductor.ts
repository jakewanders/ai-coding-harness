import { safeText } from '../text/safe.js';
import { CORE_ORDER, registerRenderer, type BriefRenderer } from '../registry/stages.js';

export const render: BriefRenderer = (ctx) => {
  const id = ctx.state?.id ?? '<id>';
  const stage = ctx.state?.stage ?? 'define';

  const lines = [
    '# conductor',
    '',
    'You are the conductor. You never do stage work yourself: one fresh subagent per stage, routed by the engine.',
    `Unit: ${id}${ctx.state ? ` (currently at ${stage}, cycle ${ctx.state.cycle}, mode ${safeText(ctx.state.mode)})` : ' (start one first with unit start)'}.`,
    '',
    '## Loop',
    '',
    '1. Ask the engine what to do next.',
    '',
    '```harness',
    `unit route { "id": "${id}" }`,
    '```',
    '',
    '2. On `decision: proceed` or `retry`, dispatch one subagent for `next` with the template below. On `blocked`, show the questions to the user, store the answers, then route again. On `done`, render the wrap-up.',
    '',
    '```harness',
    `unit answer { "id": "${id}", "answers": { "<question>": "<answer>" } }`,
    `digest wrapup { "id": "${id}" }`,
    '```',
    '',
    '3. If this is a resumed session, compare the stored status (`unit status`) with the live branch, uncommitted work and PR state yourself, and surface every disagreement before dispatching anything.',
    '',
    '## Dispatch template',
    '',
    'Send the subagent exactly this, with `<stage>` filled in:',
    '',
    '> Read `@root/skills/<stage>/SKILL.md` (root is in the brief header). First call `unit brief` with',
    `> \`{ "id": "${id}", "stage": "<stage>", "quiet": true }\`. Follow every step of the skill and`,
    '> `@root/skills/_shared/standing-rules.md`. Do not advance the unit. Finish by calling `unit report` with',
    '> your outcome (done, blocked or failed), a one-paragraph summary, any questions for the human, the review',
    '> verdict when the stage produces one, and the artifacts you wrote. If a call returns `needs_confirmation`,',
    '> stop and return its warnings instead; never acknowledge them yourself.',
    '',
    '```harness',
    `unit brief { "id": "${id}", "stage": "<stage>", "quiet": true }`,
    `unit report { "id": "${id}", "stage": "<stage>", "outcome": "done", "summary": "<paragraph>", "questions": [], "artifacts": {} }`,
    '```',
    '',
    `Stage skills: ${CORE_ORDER.map((s) => `@root/skills/${s}/SKILL.md`).join(', ')}.`,
    '',
    '## Checkpoint rules',
    '',
    '- Blocked questions go to the user verbatim; persist their answers with `unit answer`, keyed by each question\'s exact text, before routing again. Once all are answered, route returns proceed at the same stage: dispatch it again and pass the answers along.',
    '- A commit failure is retried by the engine at most twice, then it becomes a checkpoint for the user.',
    '- Check every report against the standing rules (scope, cross-check, remote refs, no posting without approval, confirmation); re-dispatch the stage on a breach.',
    '- When a call of yours or of a subagent returns `needs_confirmation`, show the warnings to the user and wait. Only if they say to go ahead, repeat the call with `acknowledge` (`unit start`, `unit claim`, `unit advance`), or pass it to `unit claim` and then repeat the call or dispatch. On `claim_required`, call `unit claim` and repeat.',
    '- The wrap_up done report releases the claim, so it is the last write on the unit. Only the unit\'s owner answers its questions.',
    '- Never post to a tracker, code host or chat yourself; subagents draft, the user approves.',
    '- After the pr stage, if the reviewbot role is wired, pull the bot threads into state with `pullreq threads`, dispatch the respond flow once (it reports for stage respond and neither claims nor releases: you keep the claim), then close; further bot rounds are the human\'s call.',
  ];
  return lines.join('\n');
};

registerRenderer('conductor', render);
