import type { BriefRenderer } from '../registry/stages.js';
import { stageBrief, type StageInfo } from './_shared.js';

export const info: StageInfo = {
  name: 'define',
  purpose: "Research the requirement: pin the source, normalize it into numbered acceptance criteria, and record related items before any code is touched.",
  roles: ['tracker', 'docs', 'design'],
  outputs: ["requirement.md with acceptance criteria AC-1\u2026", "related.md", "pinned source.md"],
  sections: ['requirement', 'decisions', 'ledger'],
  calls: (id) => [
    `spec pin { "id": "${id}", "text": "<verbatim source>", "ref": "<ticket key or url>" }`,
    `spec record { "id": "${id}", "title": "<title>", "body": "<normalized requirement>", "url": "<tracker url>" }`,
    `spec criteria { "id": "${id}", "set": ["<AC-1 text>", "<AC-2 text>"] }`,
    `spec related { "id": "${id}", "items": [{ "kind": "parent", "ref": "<key>", "title": "<title>" }] }`,
    `unit depend { "id": "${id}", "on": ["<blocking unit id>"] }`,
  ],
};

const DEPENDENCIES = [
  'Record the blocking links with `unit depend`: the tracker\'s (when the tracker role is wired) or links stated in the given text.',
  "Don't guess others, and skip the call when there are none. When a new dependency is unfinished, depend returns",
  'needs_confirmation and records nothing: per @root/skills/_shared/subagent-etiquette.md, stop and return its warnings to the conductor,',
  "who asks the user. Put any warnings a recorded depend returns in the define report's summary.",
];

export const render: BriefRenderer = (ctx) => stageBrief(info, ctx, DEPENDENCIES);
