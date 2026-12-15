import type { BriefRenderer } from '../registry/stages.js';
import { stageBrief, type StageInfo } from './_shared.js';

export const info: StageInfo = {
  name: 'wrap_up',
  purpose: "Archive the unit: clean up the worktree, update the ledger, write the digest, and mark the ticket per the status hint.",
  roles: ['tracker'],
  outputs: ["digest entry", "ledger update", "worktree removed"],
  sections: ['requirement'],
  calls: (id) => [
    `digest write { "id": "${id}", "summary": "<one paragraph>", "decisions": ["<decision>"], "tags": ["<tag>"] }`,
    `digest wrapup { "id": "${id}" }`,
    `vcs cleanup { "id": "${id}" }`,
    `unit report { "id": "${id}", "stage": "wrap_up", "outcome": "done", "summary": "<what shipped>" }`,
  ],
};

export const render: BriefRenderer = (ctx) => stageBrief(info, ctx);
