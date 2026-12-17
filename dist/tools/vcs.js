import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import '../gates/index.js';
import { envelope } from '../contracts/envelope.js';
import { baseRefFor, diffAgainst, fetchOrigin, hasRemote, isProtected, porcelainStatus, refuseLocalRef } from '../git/diff.js';
import { currentBranch, git, gitRoot } from '../git/exec.js';
import { addWorktree, containerProblem, createOrCheckoutBranch, deleteBranch, excludeFromGit, insideCheckout, isMerged, listWorktrees, mainCheckout, refExists, removeWorktree, worktreeContainer, worktreePathFor, } from '../git/worktree.js';
import { resolveMode, UnknownModeError } from '../modes.js';
import { resolveGates, transitionAllowed } from '../registry/gates.js';
import { action, defineTool, fail, recordAfter, result } from '../registry/tools.js';
import { parseRequirement } from '../spec/requirement.js';
import { branchNameFor } from '../store/ids.js';
import { writeLocal } from '../store/local.js';
import { eventsDir, readEvents } from '../store/log.js';
import { own } from '../store/own.js';
import { homeRelative } from '../store/paths.js';
import { loadUnit, note, record, requireClaim } from '../store/units.js';
import { ScreenError, dataItems, isStorable, screenOutgoing, screenedPaths } from '../store/screen.js';
import { readSharedDoc } from '../store/workdir.js';
import { safeText } from '../team/check.js';
const MAX_BRANCH_SHOWN = 255;
const MAX_GIT_ERROR = 1000;
const WITHHELD = '(message withheld: the team store screen refused it)';
/** A branch name for a response: it can be one a teammate's event wrote. */
const shownBranch = (name) => safeText(name, MAX_BRANCH_SHOWN);
/** git's error for a response: it quotes the branch name. */
const gitError = (error) => safeText(error ?? 'git failed', MAX_GIT_ERROR);
function setBranch(value) {
    return { type: 'field.set', data: { field: 'branch', value } };
}
function withUnit(ctx, id, fn) {
    const unit = loadUnit(ctx, id);
    if (!unit)
        return fail(`unit "${id}" not found in the current namespace`);
    const root = gitRoot(ctx.cwd);
    if (!root)
        return fail(`vcs: ${ctx.cwd} is not inside a git checkout`);
    return fn(unit, root);
}
/** Where the unit's files live: its worktree when it has one, else the repo root. */
function workDir(unit, root) {
    return unit.state.worktree && fs.existsSync(unit.state.worktree) ? unit.state.worktree : root;
}
function unitBranchName(unit, title) {
    if (unit.state.branch)
        return unit.state.branch;
    const reqFile = path.join(unit.dir, 'requirement.md');
    const fromReq = fs.existsSync(reqFile) ? parseRequirement(fs.readFileSync(reqFile, 'utf8')).title : '';
    return branchNameFor(unit.id, title ?? fromReq);
}
/** Prefer origin/<base> as the starting point when it exists. */
function startPoint(root, base) {
    return hasRemote(root) && refExists(root, `origin/${base}`) ? `origin/${base}` : base;
}
/** True when `dir` itself is a worktree of the repo at `root` with `branch` checked out: one this tool would make. */
function isUnitWorktree(root, dir, branch) {
    if (fs.lstatSync(dir).isSymbolicLink())
        return false;
    const real = fs.realpathSync(dir);
    return listWorktrees(root).some((w) => path.resolve(w) === real) && currentBranch(dir) === branch;
}
/** Commits this tool made whose record has not succeeded yet. Machine-local; never enters the store. */
const pendingFile = (unit) => path.join(unit.dir, '.pending-commit');
/** The branch cleanup deleted before its record succeeded. Machine-local; never enters the store. */
const deletedFile = (unit) => path.join(unit.dir, '.deleted-branch');
/**
 * What identifies that deletion: how often the branch was set or committed to, counted from the events because
 * setting the same name again leaves the state as it was. One more means the branch lives on elsewhere. A count,
 * not the last event: a sync can order another clone's event before it.
 */
function deletion(vault, unit, branch) {
    const { events } = readEvents(vault, eventsDir(vault, unit.ns, unit.id));
    const uses = events.filter((e) => e.type === 'commit.recorded' || (e.type === 'field.set' && e.data.field === 'branch'));
    return `${uses.length} ${branch}`;
}
/**
 * The branch this machine created or adopted and has not recorded yet (R53): the name can be the recorded one
 * already, so the state can't tell a retry after a refusal from a plain repeat. Machine-local; never enters the store.
 */
const madeFile = (unit) => path.join(unit.dir, '.made-branch');
/** Whether a machine-local marker says exactly this. */
function marked(file, value) {
    return fs.existsSync(file) && fs.readFileSync(file, 'utf8') === value;
}
/**
 * The unrecorded commits a retry may record: the marker's, and only while the newest is HEAD. Any other commit
 * is never adopted.
 */
function pendingCommits(unit, dir) {
    const file = pendingFile(unit);
    if (!fs.existsSync(file))
        return [];
    const shas = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    if (!shas.length || git(['rev-parse', 'HEAD'], dir).stdout !== shas.at(-1))
        return [];
    return shas.filter((sha) => !unit.state.commits.some((c) => c.sha === sha));
}
/** Record commits git already made, with the branch and the move to review, and clear the pending marker. */
function recordCommits(ctx, unit, dir, shas, warnings) {
    const branch = currentBranch(dir);
    const shown = branch === null ? null : shownBranch(branch);
    const at = ctx.now().toISOString();
    const moved = unit.state.stage === 'build';
    const history = (sha, message) => note(`commit ${sha.slice(0, 7)}: ${message}${moved && sha === shas.at(-1) ? ' (-> review)' : ''}`);
    // Git already made these, so what the store would refuse is left out: a refusal would block every later commit.
    const commits = shas.map((sha) => {
        const changed = git(['diff-tree', '--no-commit-id', '--name-only', '-r', '--root', '-z', sha], dir);
        const files = screenedPaths(changed.ok ? changed.stdout.split('\0').filter(Boolean) : []);
        const said = git(['log', '-1', '--no-show-signature', '--format=%B', sha], dir).stdout;
        const message = isStorable({ message: said }) && isStorable(history(sha, said).data) ? said : WITHHELD;
        return { sha, message, at, cycle: unit.state.cycle, files };
    });
    const { sha, message } = commits.at(-1);
    const short = sha.slice(0, 7);
    const drafts = commits.map((commit) => ({ type: 'commit.recorded', data: { commit } }));
    if (branch && branch !== unit.state.branch && isStorable(setBranch(branch).data))
        drafts.push(setBranch(branch));
    if (moved)
        drafts.push({ type: 'stage.advanced', data: { to: 'review' } });
    for (const c of commits)
        drafts.push(history(c.sha, c.message));
    const effect = {
        happened: `Committed ${short} on ${shown ?? '(detached)'}.`,
        retry: 'Repeating vcs commit records that commit instead of committing again.',
        data: { sha, branch: shown },
    };
    const next = recordAfter(effect, () => record(ctx, unit, drafts)).state;
    fs.rmSync(pendingFile(unit), { force: true });
    const warn = warnings.length ? ` Warnings: ${warnings.map((g) => g.id).join(', ')}.` : '';
    return result(`Committed ${short} on ${shown ?? '(detached)'}: ${safeText(message, 500)}.${moved ? ' Unit moved to review.' : ''}${warn}`, envelope(true, `committed ${short}`, { id: unit.id, sha, branch: shown, stage: next.stage, cycle: next.cycle, warnings }, [{ tool: 'unit', action: 'brief', why: `now at ${next.stage}; request the brief for ${unit.id}` }]));
}
export const vcsTool = defineTool({
    name: 'vcs',
    description: 'Git bookkeeping for a unit: fetch, diff against the remote base, branch, worktree, status, gated commit, cleanup.',
    actions: {
        fetch: action({
            describe: 'git fetch origin --prune; reports whether a remote exists.',
            schema: z.object({ id: z.string().describe('Unit id.') }),
            handler: async (input, ctx) => withUnit(ctx, input.id, (unit, root) => {
                const f = fetchOrigin(workDir(unit, root));
                return result(f.detail, envelope(f.ok, f.remote ? (f.ok ? 'fetched origin' : 'fetch failed') : 'no remote', { id: unit.id, remote: f.remote, detail: f.detail }));
            }),
        }),
        diff: action({
            describe: 'Fetch, then diff the working tree against origin/<base_branch> (or HEAD); unified or --stat, capped at 200 KB.',
            schema: z.object({
                id: z.string().describe('Unit id.'),
                against: z.enum(['base', 'head']).optional().describe('base (default): origin/<base_branch>; head: uncommitted changes only.'),
                ref: z.string().optional().describe('Explicit ref to diff against; local branch names are refused when a remote exists.'),
                stat: z.boolean().optional().describe('Return --stat instead of the full diff.'),
            }),
            handler: async (input, ctx) => withUnit(ctx, input.id, (unit, root) => {
                const dir = workDir(unit, root);
                const fetched = fetchOrigin(dir);
                if (!fetched.ok)
                    return fail(`vcs diff: fetch failed: ${fetched.detail}`);
                let ref;
                let remote = fetched.remote;
                let note = null;
                if (input.ref) {
                    const refusal = refuseLocalRef(dir, input.ref);
                    if (refusal)
                        return fail(`vcs diff: ${refusal}`);
                    ref = input.ref;
                }
                else if (input.against === 'head') {
                    ref = 'HEAD';
                }
                else {
                    const base = baseRefFor(dir, unit.state.base_branch);
                    if ('error' in base)
                        return fail(`vcs diff: ${base.error}`);
                    ref = base.ref;
                    remote = base.remote;
                    note = base.note;
                }
                const d = diffAgainst(dir, ref, input.stat ?? false);
                if ('error' in d)
                    return fail(`vcs diff: ${d.error}`);
                const head = `diff against ${ref}${note ? ` (${note})` : ''}${d.truncated ? ', truncated' : ''}`;
                const text = `${head}\n\n${d.text.trim() || '(no differences)'}`;
                return result(text, envelope(true, head, { id: unit.id, ref, remote, stat: input.stat ?? false, truncated: d.truncated, bytes: d.bytes, note }));
            }),
        }),
        branch: action({
            describe: 'Create or check out the unit branch (<id>-<slug>) from the base branch.',
            schema: z.object({ id: z.string().describe('Unit id.'), title: z.string().optional().describe('Title used for the branch slug.') }),
            handler: async (input, ctx) => withUnit(ctx, input.id, (unit, root) => {
                requireClaim(ctx, unit); // before git creates or checks out anything
                const dir = workDir(unit, root);
                const name = unitBranchName(unit, input.title);
                const r = createOrCheckoutBranch(dir, name, startPoint(dir, unit.state.base_branch));
                if (!r.ok)
                    return fail(`vcs branch: ${gitError(r.error)}`);
                if (r.created)
                    fs.writeFileSync(madeFile(unit), name);
                if (unit.state.branch !== name || marked(madeFile(unit), name)) {
                    const effect = {
                        happened: `${r.created ? 'Created and checked out' : 'Checked out'} branch ${shownBranch(name)}.`,
                        retry: 'Repeating vcs branch with the same title checks out that branch and records it.',
                        data: { branch: shownBranch(name), created: r.created },
                    };
                    recordAfter(effect, () => {
                        record(ctx, unit, [setBranch(name), note(`branch ${r.created ? 'created' : 'checked out'}: ${name}`)]);
                        fs.rmSync(madeFile(unit), { force: true });
                    });
                }
                const shown = shownBranch(name);
                return result(`${r.created ? 'Created' : 'Checked out'} branch ${shown}.`, envelope(true, `branch ${shown}`, { id: unit.id, branch: shown, created: r.created }));
            }),
        }),
        worktree: action({
            describe: 'Isolate the unit per repo capability isolation: a worktree at <worktree_dir>/<id> (default ../<repo>.worktrees/<id>), or a branch in place.',
            schema: z.object({ id: z.string().describe('Unit id.'), title: z.string().optional().describe('Title used for the branch slug.') }),
            handler: async (input, ctx) => withUnit(ctx, input.id, (unit, root) => {
                requireClaim(ctx, unit); // before git creates or checks out anything
                const capabilities = own(ctx.config.config.repos, unit.state.repo)?.capabilities;
                const isolation = capabilities?.isolation ?? 'worktree';
                const branch = unitBranchName(unit, input.title);
                const base = startPoint(root, unit.state.base_branch);
                if (isolation === 'branch') {
                    const wasOn = currentBranch(root);
                    const r = createOrCheckoutBranch(root, branch, base);
                    if (!r.ok)
                        return fail(`vcs worktree: ${gitError(r.error)}`);
                    if (r.created || wasOn !== branch)
                        fs.writeFileSync(madeFile(unit), branch);
                    const changed = unit.state.branch !== branch || unit.state.worktree !== null || marked(madeFile(unit), branch);
                    const effect = {
                        happened: `${r.created ? 'Created and checked out' : 'Checked out'} branch ${shownBranch(branch)} in place.`,
                        retry: 'Repeating vcs worktree with the same title checks out that branch and records it.',
                        data: { branch: shownBranch(branch), worktree: null, created: r.created },
                    };
                    if (changed) {
                        recordAfter(effect, () => {
                            record(ctx, unit, [setBranch(branch), note(`branch isolation: ${branch} in place`)]);
                            writeLocal(unit.dir, { worktree: null }, ctx.env);
                            fs.rmSync(madeFile(unit), { force: true });
                        });
                    }
                    const shown = shownBranch(branch);
                    return result(`Branch ${shown} ${r.created ? 'created' : 'checked out'} in place (isolation: branch).`, envelope(true, `branch ${shown} in place`, { id: unit.id, isolation, worktree: null, branch: shown, created: r.created }));
                }
                // A recorded worktree stays where it is; a new one goes in the configured container.
                const main = mainCheckout(root);
                const container = worktreeContainer(main, capabilities?.worktree_dir);
                if (!unit.state.worktree) {
                    const problem = containerProblem(main, container);
                    if (problem)
                        return fail(`vcs worktree: ${problem}; set capabilities.worktree_dir to a folder such as .worktrees`);
                    const rel = insideCheckout(main, container);
                    if (rel !== null) {
                        const ex = excludeFromGit(main, rel);
                        if (!ex.ok)
                            return fail(`vcs worktree: could not add /${rel}/ to .git/info/exclude: ${ex.error}`);
                    }
                }
                const dir = unit.state.worktree ?? worktreePathFor(main, unit.id, capabilities?.worktree_dir);
                const present = fs.existsSync(dir) && git(['rev-parse', '--is-inside-work-tree'], dir).ok;
                if (present) {
                    if (unit.state.worktree && unit.state.branch && !marked(madeFile(unit), branch)) {
                        return result(`Worktree already present at ${homeRelative(dir)}.`, envelope(true, 'worktree present', { id: unit.id, isolation, worktree: dir, branch: shownBranch(branch), created: false }));
                    }
                    // An unrecorded one is left from a refused record. Only exactly what this action would have made is recorded.
                    if (!isUnitWorktree(root, dir, branch)) {
                        return fail(`vcs worktree: ${homeRelative(dir)} exists but is not a worktree of this repo on branch ${shownBranch(branch)}, so it was not adopted`);
                    }
                }
                else {
                    const r = addWorktree(root, dir, branch, base);
                    if (!r.ok)
                        return fail(`vcs worktree: ${gitError(r.error)}`);
                }
                fs.writeFileSync(madeFile(unit), branch);
                const effect = {
                    happened: `The worktree at ${homeRelative(dir)} is on branch ${shownBranch(branch)}.`,
                    retry: 'Repeating vcs worktree with the same title records that worktree instead of creating another.',
                    data: { worktree: dir, branch: shownBranch(branch) },
                };
                recordAfter(effect, () => {
                    // The worktree path is local to this machine: it goes to local.json, never into the store,
                    // and only once the record succeeded, so a refused write leaves local.json as it was.
                    record(ctx, unit, [setBranch(branch), note(`worktree ${present ? 'recorded' : 'created'} on ${branch}`)]);
                    writeLocal(unit.dir, { worktree: dir }, ctx.env);
                    fs.rmSync(madeFile(unit), { force: true });
                });
                if (present)
                    return result(`Recorded the existing worktree at ${homeRelative(dir)} on branch ${shownBranch(branch)}.`, envelope(true, `worktree ${homeRelative(dir)}`, { id: unit.id, isolation, worktree: dir, branch: shownBranch(branch), created: false }));
                const shown = shownBranch(branch);
                return result(`Worktree created at ${homeRelative(dir)} on branch ${shown}.`, envelope(true, `worktree ${homeRelative(dir)}`, { id: unit.id, isolation, worktree: dir, branch: shown, created: true }));
            }),
        }),
        status: action({
            describe: 'Porcelain status of the unit worktree with ahead/behind counts.',
            schema: z.object({ id: z.string().describe('Unit id.') }),
            handler: async (input, ctx) => withUnit(ctx, input.id, (unit, root) => {
                const s = porcelainStatus(workDir(unit, root));
                if ('error' in s)
                    return fail(`vcs status: ${s.error}`);
                const text = [`branch ${s.branch ?? '(detached)'}${s.upstream ? ` → ${s.upstream}` : ''}, ahead ${s.ahead}, behind ${s.behind}`, ...(s.entries.length ? s.entries : ['clean'])].join('\n');
                return result(text, envelope(true, s.clean ? 'clean' : `${s.entries.length} change(s)`, { id: unit.id, ...s }));
            }),
        }),
        commit: action({
            describe: 'Commit everything in the worktree once the build-stage gates pass; records the commit and moves the unit to review.',
            schema: z.object({ id: z.string().describe('Unit id.'), message: z.string().min(1).describe('Commit message.') }),
            handler: async (input, ctx) => withUnit(ctx, input.id, async (unit, root) => {
                requireClaim(ctx, unit); // before gate commands and the git commit
                const dir = workDir(unit, root);
                const branch = currentBranch(dir);
                const protectedPatterns = ctx.config.config.protected_branches ?? [];
                if (branch && isProtected(branch, protectedPatterns))
                    return fail(`vcs commit: refusing to commit on protected branch "${branch}"; create the unit branch first (vcs worktree or vcs branch)`);
                const status = porcelainStatus(dir);
                if ('error' in status)
                    return fail(`vcs commit: ${status.error}`);
                const pending = pendingCommits(unit, dir);
                if (status.clean)
                    return pending.length ? recordCommits(ctx, unit, dir, pending, []) : fail('vcs commit: nothing to commit');
                // A message the store refuses would leave a commit that no retry can record. Emails are redacted, not refused.
                const screened = screenOutgoing(dataItems('commit message', { message: input.message }).map((it) => ({ ...it, kind: 'doc' })));
                if (!screened.ok)
                    throw new ScreenError(screened.findings);
                let mode;
                try {
                    mode = resolveMode(unit.state.mode, ctx.config.config);
                }
                catch (e) {
                    if (!(e instanceof UnknownModeError))
                        throw e;
                    mode = resolveMode('thorough', ctx.config.config);
                }
                const gates = await resolveGates('build', { state: unit.state, config: ctx.config.config, unitDir: unit.dir, worktree: unit.state.worktree, cwd: ctx.cwd, vault: ctx.vault, readDoc: (name) => readSharedDoc(ctx.vault, unit.state, name) }, mode);
                const verdict = transitionAllowed(gates);
                if (!verdict.ok) {
                    const lines = ['Commit refused: build-stage gates are failing.', ...verdict.blocking.map((g) => `- ${g.id}: ${g.remedy ?? 'no remedy given'}`)];
                    return result(lines.join('\n'), envelope(false, 'commit blocked by gates', { id: unit.id, blocking: verdict.blocking, warnings: verdict.warnings }));
                }
                // The gates can take minutes: judge the claim again on the store as it is now, before anything is staged.
                const fresh = loadUnit(ctx, unit.id, { materialize: false, ns: unit.ns });
                if (!fresh)
                    return fail(`vcs commit: unit "${unit.id}" can no longer be read`);
                requireClaim(ctx, fresh);
                const add = git(['add', '-A'], dir);
                if (!add.ok)
                    return fail(`vcs commit: git add failed: ${add.stderr}`);
                const commit = git(['commit', '-q', '-m', input.message], dir);
                if (!commit.ok)
                    return fail(`vcs commit: git commit failed: ${commit.stderr || commit.stdout}`);
                const shas = [...pending, git(['rev-parse', 'HEAD'], dir).stdout];
                fs.writeFileSync(pendingFile(unit), `${shas.join('\n')}\n`);
                return recordCommits(ctx, unit, dir, shas, verdict.warnings);
            }),
        }),
        cleanup: action({
            describe: 'Remove the unit worktree, delete its branch if merged into the base, and clear state.worktree.',
            schema: z.object({ id: z.string().describe('Unit id.') }),
            handler: async (input, ctx) => withUnit(ctx, input.id, (unit, root) => {
                const mark = unit.state.branch ? deletion(ctx.vault, unit, unit.state.branch) : ''; // as of the state being cleaned up
                requireClaim(ctx, unit); // before anything is removed
                const notes = [];
                // The same notes for the store's history, without the machine-local worktree path.
                const shared = [];
                let worktreeRemoved = false;
                if (unit.state.worktree) {
                    const r = removeWorktree(root, unit.state.worktree);
                    if (!r.ok)
                        return fail(`vcs cleanup: ${r.error}`);
                    worktreeRemoved = true;
                    notes.push(`removed worktree ${homeRelative(unit.state.worktree)}`);
                    shared.push('removed worktree');
                }
                let branchDeleted = false;
                const branch = unit.state.branch;
                if (branch && refExists(root, `refs/heads/${branch}`)) {
                    const into = startPoint(root, unit.state.base_branch);
                    if (currentBranch(root) === branch) {
                        notes.push(`branch ${branch} is checked out here; not deleted`);
                        shared.push(notes.at(-1));
                    }
                    else if (isMerged(root, branch, into)) {
                        const d = deleteBranch(root, branch, true);
                        branchDeleted = d.ok;
                        if (d.ok)
                            fs.writeFileSync(deletedFile(unit), mark);
                        notes.push(d.ok ? `deleted merged branch ${branch}` : `could not delete ${branch}: ${d.error}`);
                        // git's error text can name local paths; keep it out of the store.
                        shared.push(d.ok ? notes.at(-1) : `could not delete ${branch}`);
                    }
                    else {
                        notes.push(`branch ${branch} is not merged into ${into}; kept`);
                        shared.push(notes.at(-1));
                    }
                }
                else if (branch && marked(deletedFile(unit), mark)) {
                    branchDeleted = true; // by this action, before its record was refused
                    notes.push(`deleted merged branch ${branch}`);
                    shared.push(notes.at(-1));
                }
                const recordCleanup = () => {
                    record(ctx, unit, [...(branchDeleted ? [setBranch(null)] : []), note(`cleanup: ${shared.join('; ') || 'nothing to do'}`)], { needsClaim: true });
                    writeLocal(unit.dir, { worktree: null }, ctx.env);
                    fs.rmSync(deletedFile(unit), { force: true });
                };
                if (worktreeRemoved || branchDeleted) {
                    const effect = {
                        happened: `${safeText(notes.join('; '), 500)}.`,
                        retry: 'Repeating vcs cleanup is safe: what is already removed is skipped.',
                        data: { worktree_removed: worktreeRemoved, branch_deleted: branchDeleted },
                    };
                    recordAfter(effect, recordCleanup);
                }
                else {
                    recordCleanup();
                }
                const shown = notes.map((line) => safeText(line, 500));
                return result(shown.join('\n') || 'Nothing to clean up.', envelope(true, 'cleanup done', { id: unit.id, worktree_removed: worktreeRemoved, branch_deleted: branchDeleted, notes: shown }));
            }),
        }),
    },
});
