import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { main } from '../../src/cli.js';
import { ensureStore, storeHead } from '../../src/store/log.js';
import { shownUrl } from '../../src/team/setup.js';
import { pendingCount } from '../../src/team/sync.js';
import { makeTeam, teamGit, teammatePushes } from '../helpers/team.js';
import { makeTmpDir } from '../helpers/tmp.js';

const FIX = 'git config --global user.email you@example.com';

/** Run the command line and collect what it prints. */
async function run(argv: string[], env: NodeJS.ProcessEnv, cwd = makeTmpDir('cli-cwd')) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(argv, env, { out: (s) => out.push(s), err: (s) => err.push(s) }, cwd);
  return { code, out: out.join('\n'), err: err.join('\n') };
}

/**
 * A machine: temp home, temp config, an identity, and a store path that does not exist yet. HARNESS_VAULT is left
 * unset so the commands use (and record) team.path. Git global config is cut off, so only the env names who acts.
 */
function machine(opts: { email?: boolean; vault?: string } = {}) {
  const home = makeTmpDir('cli-home');
  const config = path.join(makeTmpDir('cli-config'), 'config.yaml');
  const env: NodeJS.ProcessEnv = { ...process.env, HARNESS_HOME: home, HOME: home, HARNESS_CONFIG: config, GIT_CONFIG_GLOBAL: '/dev/null' };
  delete env.HARNESS_VAULT;
  delete env.HARNESS_IDENTITY;
  if (opts.email !== false) env.HARNESS_IDENTITY = 'ada@example.com';
  if (opts.vault) env.HARNESS_VAULT = opts.vault;
  const store = opts.vault ?? path.join(home, '.harness', 'team');
  const readConfig = (): Record<string, any> => parse(fs.readFileSync(config, 'utf8'));
  return { home, config, env, store, readConfig };
}

function emptyRemote(): string {
  const base = makeTmpDir('cli-remote');
  const remote = path.join(base, 'team.git');
  teamGit(base, 'init', '-q', '--bare', '-b', 'main', remote);
  return remote;
}

const remoteHas = (remote: string, file: string): boolean => {
  try {
    teamGit(remote, 'cat-file', '-e', `refs/heads/main:${file}`);
    return true;
  } catch {
    return false;
  }
};

const noStack = (text: string) => expect(text).not.toMatch(/\n\s+at /);

describe('harness team init', () => {
  it('init on an empty bare repo pushes harness-team.yaml', async () => {
    const remote = emptyRemote();
    const m = machine();
    const r = await run(['team', 'init', remote], m.env);
    expect(r.code, r.err).toBe(0);
    expect(remoteHas(remote, 'harness-team.yaml')).toBe(true);
    expect(teamGit(remote, 'rev-parse', 'refs/heads/main')).toBe(storeHead(m.store));
    expect(pendingCount(m.store)).toBe(0);
    expect(m.readConfig().team).toEqual({ remote, path: '~/.harness/team' });
    expect(r.out).toContain(remote);
  });

  it('init refuses a repo that is not a team store', async () => {
    const remote = emptyRemote();
    const scratch = makeTmpDir('cli-project');
    teamGit(scratch, 'clone', '-q', remote, 'c');
    fs.writeFileSync(path.join(scratch, 'c', 'README.md'), 'a project\n');
    teamGit(path.join(scratch, 'c'), 'add', 'README.md');
    teamGit(path.join(scratch, 'c'), '-c', 'user.name=P', '-c', 'user.email=p@example.test', 'commit', '-q', '-m', 'project');
    teamGit(path.join(scratch, 'c'), 'push', '-q', 'origin', 'HEAD:refs/heads/main');
    const before = teamGit(remote, 'rev-parse', 'refs/heads/main');
    const m = machine();
    const r = await run(['team', 'init', remote], m.env);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/not a team store/);
    noStack(r.err);
    expect(teamGit(remote, 'rev-parse', 'refs/heads/main')).toBe(before);
    expect(fs.existsSync(m.store)).toBe(false);
    expect(fs.existsSync(m.config)).toBe(false);
  });

  it('init on a remote that already has a team store refuses and points at team join', async () => {
    const { remote } = makeTeam(0);
    const m = machine();
    const r = await run(['team', 'init', remote], m.env);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/already has a team store/);
    expect(r.err).toContain(`harness team join ${remote}`);
    expect(fs.existsSync(m.store)).toBe(false);
    expect(fs.existsSync(m.config)).toBe(false);
  });

  it('init adopts a local solo store and pushes its history', async () => {
    const remote = emptyRemote();
    const m = machine();
    ensureStore(m.store);
    const head = storeHead(m.store);
    const r = await run(['team', 'init', remote], m.env);
    expect(r.code, r.err).toBe(0);
    expect(teamGit(remote, 'rev-parse', 'refs/heads/main')).toBe(head);
    expect(m.readConfig().team.remote).toBe(remote);
  });

  it('init refuses a store path that holds something else', async () => {
    const remote = emptyRemote();
    const m = machine();
    fs.mkdirSync(m.store, { recursive: true });
    fs.writeFileSync(path.join(m.store, 'notes.txt'), 'mine\n');
    const r = await run(['team', 'init', remote], m.env);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/not empty|not a team store/);
    expect(fs.readdirSync(m.store)).toEqual(['notes.txt']);
    expect(teamGit(remote, 'for-each-ref')).toBe('');
  });
});

describe('harness team join', () => {
  it('join clones and writes team.remote to the user config', async () => {
    const { remote } = makeTeam(0);
    const m = machine();
    fs.writeFileSync(m.config, '# my settings\nkits:\n  - web # keep me\nteam:\n  poll_seconds: 20\n');
    const r = await run(['team', 'join', remote], m.env);
    expect(r.code, r.err).toBe(0);
    expect(fs.existsSync(path.join(m.store, 'harness-team.yaml'))).toBe(true);
    expect(storeHead(m.store)).toBe(teamGit(remote, 'rev-parse', 'refs/heads/main'));
    expect(teamGit(m.store, 'config', '--get', 'remote.origin.url')).toBe(remote);
    expect(pendingCount(m.store)).toBe(0);
    const text = fs.readFileSync(m.config, 'utf8');
    expect(text).toContain('# my settings');
    expect(text).toContain('# keep me');
    expect(m.readConfig()).toEqual({ kits: ['web'], team: { poll_seconds: 20, remote, path: '~/.harness/team' } });
    expect(fs.readdirSync(path.dirname(m.config))).toEqual(['config.yaml']); // no temp file left behind
  });

  it('join refuses without an email', async () => {
    const { remote } = makeTeam(0);
    const m = machine({ email: false });
    const r = await run(['team', 'join', remote], m.env);
    expect(r.code).toBe(1);
    expect(r.err).toContain(FIX);
    noStack(r.err);
    expect(fs.existsSync(m.store)).toBe(false);
    expect(fs.existsSync(m.config)).toBe(false);
  });

  it('join refuses a non-empty store path, a solo store included, and names the ways out', async () => {
    const { remote } = makeTeam(0);
    const m = machine();
    ensureStore(m.store);
    const head = storeHead(m.store);
    const r = await run(['team', 'join', remote], m.env);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/move it aside/i);
    expect(r.err).toContain(`harness team init ${remote}`);
    expect(storeHead(m.store)).toBe(head);
    expect(fs.existsSync(m.config)).toBe(false);
  });

  it('join into an existing empty folder works', async () => {
    const { remote } = makeTeam(0);
    const m = machine({ vault: makeTmpDir('cli-vault') });
    const r = await run(['team', 'join', remote], m.env);
    expect(r.code, r.err).toBe(0);
    expect(fs.existsSync(path.join(m.store, 'harness-team.yaml'))).toBe(true);
  });

  it('join refuses a remote whose history fails the incoming check and leaves nothing behind', async () => {
    const { remote } = makeTeam(0);
    teammatePushes(remote, { '.gitattributes': '* filter=evil\n' });
    const m = machine();
    const r = await run(['team', 'join', remote], m.env);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/refused incoming commit/);
    expect(fs.existsSync(m.store)).toBe(false);
    expect(fs.readdirSync(path.join(m.home, '.harness'))).toEqual([]);
    expect(fs.existsSync(m.config)).toBe(false);
  });

  it('join refuses a remote that is not a team store', async () => {
    const remote = emptyRemote();
    const m = machine();
    const r = await run(['team', 'join', remote], m.env);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/no team store|harness team init/);
    expect(fs.existsSync(m.store)).toBe(false);
  });

  it('join again on the same remote says so and succeeds', async () => {
    const { remote } = makeTeam(0);
    const m = machine();
    expect((await run(['team', 'join', remote], m.env)).code).toBe(0);
    const again = await run(['team', 'join', remote], m.env);
    expect(again.code, again.err).toBe(0);
    expect(again.out).toMatch(/already/i);
  });

  it('shows remote urls without credentials', () => {
    expect(shownUrl('https://ada:s3cret@example.test/team.git')).toBe('https://example.test/team.git');
    expect(shownUrl('ssh://git:tok@example.test:2222/acme/team.git')).toBe('ssh://example.test:2222/acme/team.git');
    expect(shownUrl('git@example.test:acme/team.git')).toBe('git@example.test:acme/team.git');
  });

  it('prints remote urls without credentials, with no network (final wave A3)', async () => {
    const m = machine();
    // git rewrites the credentialed url to a local path that does not exist, so nothing leaves this machine.
    const gitconfig = path.join(makeTmpDir('cli-gitconfig'), 'gitconfig');
    const missing = path.join(makeTmpDir('cli-missing'), 'nowhere');
    fs.writeFileSync(gitconfig, `[url "${missing}/"]\n\tinsteadOf = https://ada:s3cret@example.test/\n`);
    // Network git runs with the process env (as the real CLI does), so the rewrite goes there for this call only.
    const saved = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = gitconfig;
    let r: Awaited<ReturnType<typeof run>>;
    try {
      r = await run(['team', 'join', 'https://ada:s3cret@example.test/team.git'], { ...m.env, GIT_CONFIG_GLOBAL: gitconfig });
    } finally {
      if (saved === undefined) delete process.env.GIT_CONFIG_GLOBAL;
      else process.env.GIT_CONFIG_GLOBAL = saved;
    }
    expect(r.code).toBe(1);
    expect(`${r.out}\n${r.err}`).not.toContain('s3cret');
    expect(r.err).toContain('https://example.test/team.git');
    expect(r.err).toContain('nowhere'); // git tried the rewritten local path, not the host
    noStack(r.err);
  });
});

describe('harness team status and sync', () => {
  it('status prints the team summary of a joined machine', async () => {
    const { remote } = makeTeam(0);
    const m = machine();
    expect((await run(['team', 'join', remote], m.env)).code).toBe(0);
    const r = await run(['team', 'status'], m.env);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain(remote);
  });

  it('status says a machine has not joined, and exits 1', async () => {
    const m = machine();
    fs.writeFileSync(m.config, 'team:\n  remote: /nowhere/team.git\n');
    const r = await run(['team', 'status'], m.env);
    expect(r.code).toBe(1);
    expect(`${r.out}\n${r.err}`).toMatch(/has not joined/);
  });

  it('sync still runs the loop for the background push', async () => {
    const { remote } = makeTeam(0);
    const m = machine();
    expect((await run(['team', 'join', remote], m.env)).code).toBe(0);
    const r = await run(['team', 'sync'], m.env);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/^Synced: /);
    expect(await run(['team', 'sync', '--quiet'], m.env)).toEqual({ code: 0, out: '', err: '' });
  });
});

describe('usage', () => {
  it('unknown command prints usage and exits 2', async () => {
    const m = machine();
    for (const argv of [[], ['frobnicate'], ['team'], ['team', 'push'], ['team', 'init'], ['team', 'join', 'a', 'b'], ['team', 'status', '--x']]) {
      const r = await run(argv, m.env);
      expect(r.code, argv.join(' ')).toBe(2);
      expect(r.err).toMatch(/^usage: harness /);
      expect(r.err).toContain('harness team init <remote>');
    }
  });
});
