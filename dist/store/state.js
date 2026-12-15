import { STATE_SCHEMA } from './schema.js';
export { STATE_SCHEMA };
/** Where a unit comes from; `unit start` takes exactly these. */
export const SOURCE_KINDS = ['ticket', 'pr', 'url', 'file', 'conversation', 'text'];
export function createState(init, now = () => new Date()) {
    const at = now().toISOString();
    return {
        schema: STATE_SCHEMA,
        id: init.id,
        repo: init.repo,
        tracked: init.tracked,
        source: { ...init.source },
        mode: init.mode,
        stage: 'define',
        cycle: 0,
        kind: 'unknown',
        worktree: null,
        branch: null,
        base_branch: init.base_branch,
        evidence: [],
        commits: [],
        runs: [],
        pr: null,
        timers: [],
        answers: {},
        created_at: at,
        updated_at: at,
    };
}
