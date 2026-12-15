import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { openUrl, projectHash, startBoard } from '../board/server.js';
import { DEFAULTS } from '../config/defaults.js';
import { loadConfig } from '../config/load.js';
import { allGates } from '../registry/gates.js';
import { findTool } from '../registry/index.js';
import { dispatch } from '../registry/tools.js';
import { toolNamespace } from '../store/namespace.js';
import { vaultRoot } from '../store/paths.js';
import { resolveActor } from '../team/identity.js';
import { initTeam, joinTeam } from '../team/setup.js';
import { runSyncLoop, scrubDetail } from '../team/sync.js';
/** The story was stopped from outside (Ctrl+C) before it finished. */
export class DemoStopped extends Error {
    constructor() {
        super('Stopped the demo before the story finished.');
        this.name = 'DemoStopped';
    }
}
/** A step did not do what the story needs. The message is a plain sentence. */
export class DemoError extends Error {
    constructor(message) {
        super(message);
        this.name = 'DemoError';
    }
}
const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEFAULT_PORT = 4477;
/** The project both machines check out. Its origin is never contacted: only its url names the namespace. */
const PROJECT_ORIGIN = 'git@example.test:demo/shop.git';
const QUESTION = 'Should the checkout button say "Pay now" or "Buy"?';
const ANSWER = 'Pay now.';
const MODE = 'demo';
/** Everything that decides where the harness reads and writes, and who it thinks is acting. */
const MANAGED_ENV = [
    'HOME', 'HARNESS_HOME', 'HARNESS_VAULT', 'HARNESS_LOCAL', 'HARNESS_CACHE', 'HARNESS_CONFIG', 'HARNESS_IDENTITY',
    'HARNESS_SESSION_ID', 'HARNESS_KIT_PATHS', 'HARNESS_HOOK_IMPL', 'HARNESS_ALLOW_PROTECTED', 'GIT_CONFIG_GLOBAL',
    'GIT_CONFIG_NOSYSTEM', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_PARAMETERS', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_AUTHOR_DATE',
    'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'GIT_COMMITTER_DATE', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE',
];
const ADA = { key: 'ada', first: 'Ada', name: 'Ada Example', email: 'ada@example.test' };
const BEN = { key: 'ben', first: 'Ben', name: 'Ben Example', email: 'ben@example.test' };
/** Apply a machine's environment to this process; returns the function that puts the previous one back. */
function apply(m) {
    const saved = new Map(MANAGED_ENV.map((k) => [k, process.env[k]]));
    for (const k of MANAGED_ENV) {
        const v = m.env[k];
        if (v === undefined)
            delete process.env[k];
        else
            process.env[k] = v;
    }
    return () => {
        for (const [k, v] of saved) {
            if (v === undefined)
                delete process.env[k];
            else
                process.env[k] = v;
        }
    };
}
/**
 * Run `fn` as machine `m`: its environment is the process's while `fn` runs, and is taken away after. A stop
 * request (Ctrl+C) is let in before each step and ends the story there.
 */
async function as(m, fn, signal) {
    await new Promise((resolve) => setImmediate(resolve));
    if (signal?.aborted)
        throw new DemoStopped();
    const restore = apply(m);
    try {
        return await fn();
    }
    finally {
        restore();
    }
}
function git(cwd, ...args) {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
    if (r.status !== 0)
        throw new DemoError(`Could not set up the practice project: git ${args[0]} failed (${scrubDetail((r.stderr ?? '').trim())}).`);
}
/** The demo's run mode: sketch's stages, with every registered gate off, since the demo has no code to check. */
function demoMode() {
    const demote = Object.fromEntries(allGates().map((g) => [g.id, 'off']).sort(([a], [b]) => a.localeCompare(b)));
    return { extends: 'sketch', demote };
}
/** A machine's home, git identity, config and project checkout, all under its own folder. Must run as `m`. */
function setUpMachine(m) {
    const home = m.env.HOME;
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(m.env.GIT_CONFIG_GLOBAL, `[user]\n\tname = ${m.person.name}\n\temail = ${m.person.email}\n`);
    fs.writeFileSync(m.env.HARNESS_CONFIG, stringify({ modes: { [MODE]: demoMode() } }));
    fs.mkdirSync(m.project, { recursive: true });
    git(m.project, 'init', '-q', '-b', 'main');
    git(m.project, 'remote', 'add', 'origin', PROJECT_ORIGIN);
    fs.writeFileSync(path.join(m.project, 'README.md'), 'A practice shop for the harness demo.\n');
    git(m.project, 'add', 'README.md');
    git(m.project, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Start the shop');
}
function machineFor(base, person) {
    const dir = path.join(base, person.key);
    const home = path.join(dir, 'home');
    // Anything the caller exported for git or the hooks is left unset, so commits are made and attributed here.
    const unset = Object.fromEntries(MANAGED_ENV.map((k) => [k, undefined]));
    return {
        person,
        store: path.join(dir, 'team'),
        project: path.join(dir, 'shop'),
        env: {
            ...unset,
            HOME: home,
            HARNESS_HOME: home,
            HARNESS_VAULT: path.join(dir, 'team'),
            HARNESS_LOCAL: path.join(dir, 'local'),
            HARNESS_CACHE: path.join(dir, 'cache'),
            HARNESS_CONFIG: path.join(dir, 'config.yaml'),
            HARNESS_IDENTITY: person.email,
            HARNESS_SESSION_ID: `${person.key}-demo-session`,
            GIT_CONFIG_GLOBAL: path.join(home, '.gitconfig'),
            GIT_CONFIG_NOSYSTEM: '1',
        },
    };
}
/** The tool context a session on `m` would build. Must run as `m`. */
function contextOf(m) {
    const env = { ...process.env };
    const config = loadConfig({ cwd: m.project, env, pluginRoot: PLUGIN_ROOT });
    // Both machines share this host, so each gets its own machine id, as two laptops would.
    const actor = { ...resolveActor(m.project, env), machine: `${m.person.key}-laptop` };
    return {
        cwd: m.project, env, config, vault: vaultRoot(env, config.config.team?.path), root: PLUGIN_ROOT,
        now: () => new Date(), actor, syncMode: 'inline',
    };
}
const unit = (ctx, input) => dispatch(findTool('unit'), input, ctx);
/** The result, or a plain sentence saying which step went wrong. */
function must(r, step) {
    if (!r.envelope.ok)
        throw new DemoError(`${step} did not work: ${r.envelope.summary}.`);
    return r;
}
function command(r, step) {
    if (r.code !== 0)
        throw new DemoError(`${step} did not work: ${r.err.join(' ')}`);
}
const warningsOf = (r) => (r.envelope.data?.warnings ?? []);
const tokenOf = (r) => String(r.envelope.data.acknowledge ?? '');
/** Run the story. Resolves once it is told (and the board is serving, when `open`); rejects with the step that failed. */
export async function runDemo(opts) {
    const { io, signal } = opts;
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-demo-')));
    const remote = path.join(base, 'team.git');
    const ada = machineFor(base, ADA);
    const ben = machineFor(base, BEN);
    let board = null;
    let restoreBoardEnv = null;
    let closed = false;
    const close = async () => {
        if (closed)
            return;
        closed = true;
        try {
            if (board)
                await board.close();
        }
        finally {
            restoreBoardEnv?.();
            if (!opts.keep)
                fs.rmSync(base, { recursive: true, force: true });
        }
    };
    try {
        await as(ada, () => {
            fs.mkdirSync(base, { recursive: true });
            git(base, 'init', '-q', '--bare', '-b', 'main', remote);
            setUpMachine(ada);
            io.out('The demo set up a practice team remote and two machines, one for Ada Example and one for Ben Example.');
            command(initTeam(remote, { env: { ...process.env }, cwd: ada.project, pluginRoot: PLUGIN_ROOT }), 'Creating the team store');
            io.out('Ada created the team store on the practice remote.');
        }, signal);
        await as(ben, () => {
            setUpMachine(ben);
            command(joinTeam(remote, { env: { ...process.env }, cwd: ben.project, pluginRoot: PLUGIN_ROOT }), 'Joining the team store');
            io.out('Ben joined the team store from his machine.');
            io.out('Both machines use a demo run mode that turns every stage gate off, because the demo has no real code to check.');
        }, signal);
        // 1. Ada starts and claims DEMO-1.
        await as(ada, async () => {
            const r = must(await unit(contextOf(ada), { action: 'start', source: 'ticket', ref: 'DEMO-1', mode: MODE, text: 'Add a checkout button to the shop.' }), 'Starting DEMO-1');
            if (r.envelope.data.tentative)
                throw new DemoError("Ada's claim on DEMO-1 did not reach the practice remote.");
            io.out('Ada started DEMO-1 and claimed it, and her claim reached the team remote.');
        }, signal);
        // 2. Ben tries to claim DEMO-1 and is warned.
        await as(ben, async () => {
            const r = await unit(contextOf(ben), { action: 'claim', id: 'DEMO-1' });
            if (r.envelope.summary !== 'needs_confirmation')
                throw new DemoError(`Ben's claim on DEMO-1 should have asked first, but it said: ${r.envelope.summary}.`);
            io.out('Ben tried to claim DEMO-1, and the harness warned him before taking it:');
            for (const w of warningsOf(r))
                io.out(`  - ${w.message}`);
            io.out("The demo plays Ben's user and says no, so DEMO-1 stays with Ada.");
        }, signal);
        // 3. Ben starts DEMO-2, which depends on DEMO-1.
        await as(ben, async () => {
            must(await unit(contextOf(ben), { action: 'start', source: 'ticket', ref: 'DEMO-2', mode: MODE, text: 'Show a receipt after checkout.' }), 'Starting DEMO-2');
            io.out('Ben started DEMO-2 and claimed it.');
            const asked = await unit(contextOf(ben), { action: 'depend', id: 'DEMO-2', on: ['DEMO-1'] });
            if (asked.envelope.summary !== 'needs_confirmation')
                throw new DemoError(`Making DEMO-2 wait on DEMO-1 should have asked first, but it said: ${asked.envelope.summary}.`);
            io.out('Ben made DEMO-2 wait on DEMO-1, and the harness asked first:');
            for (const w of warningsOf(asked))
                io.out(`  - ${w.message}`);
            must(await unit(contextOf(ben), { action: 'depend', id: 'DEMO-2', on: ['DEMO-1'], acknowledge: tokenOf(asked) }), 'Making DEMO-2 wait on DEMO-1');
            io.out("The demo plays Ben's user and says yes, so Ben repeats the call with the confirmation token and DEMO-2 now waits on DEMO-1.");
            must(await unit(contextOf(ben), { action: 'release', id: 'DEMO-2' }), 'Releasing DEMO-2');
            io.out('Ben released DEMO-2 until DEMO-1 is done.');
        }, signal);
        // 4. Ada reports blocked with a question.
        await as(ada, async () => {
            const ctx = contextOf(ada);
            must(await unit(ctx, { action: 'report', id: 'DEMO-1', stage: 'define', outcome: 'blocked', summary: 'The button text is not decided.', questions: [QUESTION] }), 'Reporting DEMO-1 blocked');
            const routed = await unit(contextOf(ada), { action: 'route', id: 'DEMO-1' });
            if (routed.envelope.summary !== 'blocked at define')
                throw new DemoError(`DEMO-1 should be waiting on its owner, but routing said: ${routed.envelope.summary}.`);
            io.out(`Ada reported DEMO-1 blocked with a question for its owner: ${QUESTION}`);
        }, signal);
        // 5. Ada answers.
        await as(ada, async () => {
            must(await unit(contextOf(ada), { action: 'answer', id: 'DEMO-1', answers: { [QUESTION]: ANSWER } }), 'Answering the question');
            io.out(`Ada answered the question: ${ANSWER}`);
        }, signal);
        // 6. Ada advances DEMO-1 to done.
        await as(ada, async () => {
            const route = async (to) => {
                const r = must(await unit(contextOf(ada), { action: 'route', id: 'DEMO-1' }), `Moving DEMO-1 to ${to}`);
                if (!r.envelope.summary.endsWith(`-> ${to}`))
                    throw new DemoError(`DEMO-1 should have moved to ${to}, but routing said: ${r.envelope.summary}.`);
            };
            const report = async (stage, summary) => {
                must(await unit(contextOf(ada), { action: 'report', id: 'DEMO-1', stage, outcome: 'done', summary }), `Reporting ${stage} done`);
            };
            await report('define', `Settled the button text: ${ANSWER}`);
            await route('build');
            await report('build', 'Added the Pay now button.');
            await route('pr');
            await report('pr', 'Opened the pull request.');
            await route('wrap_up');
            await report('wrap_up', 'Merged and wrapped up.');
            const done = must(await unit(contextOf(ada), { action: 'route', id: 'DEMO-1' }), 'Finishing DEMO-1');
            if (done.envelope.summary !== 'done')
                throw new DemoError(`DEMO-1 should be done, but routing said: ${done.envelope.summary}.`);
            const synced = runSyncLoop(ada.store);
            if (!synced.ok)
                throw new DemoError(`Ada's machine could not sync with the practice remote: ${synced.detail}`);
            io.out('Ada built DEMO-1, opened its pull request and wrapped it up, then reported it done, which released her claim.');
            io.out('DEMO-1 is done, so DEMO-2 is ready for Ben to pick up.');
        }, signal);
        let url = null;
        if (opts.serve) {
            if (opts.signal?.aborted)
                throw new DemoStopped();
            // The board keeps running as Ada's machine until it is closed.
            restoreBoardEnv = apply(ada);
            const ctx = contextOf(ada);
            const config = ctx.config.config;
            board = await startBoard({
                storeRoot: ada.store, boardDir: path.join(PLUGIN_ROOT, 'board'), port: opts.port ?? DEFAULT_PORT,
                intervalSeconds: config.team?.poll_seconds ?? DEFAULTS.team.poll_seconds,
                staleMinutes: config.team?.stale_after_minutes ?? DEFAULTS.team.stale_after_minutes,
            });
            url = `${board.url}${projectHash(toolNamespace(ctx))}`;
            io.out(`The board for Ada's machine is serving at ${url}.`);
            if (opts.open)
                (opts.opener ?? openUrl)(url);
        }
        if (opts.keep)
            await as(ada, () => io.out(`The demo kept the practice team in ${base}.`));
        if (!opts.serve)
            await close();
        return { remote, machines: [ada.store, ben.store], url, close };
    }
    catch (e) {
        await close();
        if (opts.keep)
            io.err(`The demo kept the practice team in ${base}.`);
        throw e;
    }
}
