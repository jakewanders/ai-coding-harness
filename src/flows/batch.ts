import { registerRenderer, type BriefRenderer } from '../registry/stages.js';
import { OVERLAP_THRESHOLD } from '../conductor/cluster.js';

export const render: BriefRenderer = () => [
  '# batch',
  '',
  'Run several units as a batch: pre-flight each one (define only), cluster by predicted file overlap, get the grouping approved, then conduct the groups sequentially with cross-linked state.',
  '',
  '## Steps',
  '',
  '1. Start every unit from its ticket; each start claims it, so from the second one on expect `needs_confirmation` and ask the user before repeating it with `acknowledge`. For each, dispatch the define stage exactly as the conductor would (`unit brief` with `quiet: true`, `unit report`, `unit route`) and stop after it; ask the define subagent to end requirement.md with a `Files:` line naming the paths it expects the build to touch.',
  `2. Predict each unit's files from that Files: line and any backticked paths in requirement.md (plus plan.md when one exists). Cluster the units: two units share a group when the Jaccard overlap of their predicted files is at least ${OVERLAP_THRESHOLD}; overlap is transitive.`,
  '3. **Approval checkpoint.** Show the proposed grouping to the user as a table (group → ids → shared files) and wait for explicit approval or edits. Do not start any group before approval.',
  '4. Link the members of each group with `unit link` so every state lists its batch siblings; briefs and PR bodies can then cross-reference them.',
  '5. Conduct the groups sequentially: for each group, run the conductor loop for its units in order, one unit at a time, so shared files are never edited by two units at once. Between groups, refresh remote refs.',
  '6. Render one wrap-up per unit and a short batch summary (groups, PRs, deferred items).',
  '',
  '## Calls',
  '',
  '```harness',
  'unit start { "source": "ticket", "ref": "<id>" }',
  'unit brief { "id": "<id>", "stage": "define", "quiet": true }',
  'unit route { "id": "<id>" }',
  'unit link { "id": "<id>", "related": ["<sibling id>"] }',
  'unit brief { "id": "<id>", "stage": "conductor", "quiet": true }',
  'digest wrapup { "id": "<id>" }',
  '```',
  '',
  'Standing rules apply to every dispatch; the approval checkpoint is not optional.',
].join('\n');

registerRenderer('batch', render);
