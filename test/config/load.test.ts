import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DEFAULTS } from '../../src/config/defaults.js';
import { deepMerge, loadConfig } from '../../src/config/load.js';
import { documentError, parseYamlDocument } from '../../src/config/yaml.js';
import { makeTmpDir } from '../helpers/tmp.js';

const fixtures = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'config');

function fixture(name: string): string {
  return fs.readFileSync(path.join(fixtures, name), 'utf8');
}

/** A fake git checkout: `<root>/.git` plus an optional `.harness.yaml`, cwd nested below. */
function fakeRepo(repoYaml?: string): { root: string; cwd: string } {
  const root = makeTmpDir('harness-repo');
  fs.mkdirSync(path.join(root, '.git'));
  const cwd = path.join(root, 'packages', 'deep');
  fs.mkdirSync(cwd, { recursive: true });
  if (repoYaml !== undefined) fs.writeFileSync(path.join(root, '.harness.yaml'), repoYaml);
  return { root, cwd };
}

function userFile(text: string): string {
  const file = process.env.HARNESS_CONFIG!;
  fs.writeFileSync(file, text);
  return file;
}

describe('deepMerge', () => {
  it('merges maps recursively and replaces lists and scalars', () => {
    const base = { a: { x: 1, y: [1, 2], z: { k: 'base' } }, s: 'base', list: [1] };
    const over = { a: { y: [3], z: { j: 'over' } }, s: 'over' };
    expect(deepMerge(base, over)).toEqual({ a: { x: 1, y: [3], z: { k: 'base', j: 'over' } }, s: 'over', list: [1] });
  });

  it('ignores undefined overrides but honours null', () => {
    expect(deepMerge({ a: 1, b: 2 } as { a: number | null; b: number | undefined }, { a: null, b: undefined })).toEqual({ a: null, b: 2 });
  });
});

describe('parseYamlDocument and documentError', () => {
  it('returns the value for valid yaml', () => {
    const located = parseYamlDocument('a: 1\n');
    expect(documentError(located, 'f.yaml')).toBeNull();
    expect(located.doc.toJS()).toEqual({ a: 1 });
  });

  it('returns an error with a line for a syntax error', () => {
    const r = { error: documentError(parseYamlDocument(fixture('syntax-error.yaml')), 'f.yaml') };
    expect('error' in r).toBe(true);
    if ('error' in r) {
      expect(r.error.file).toBe('f.yaml');
      expect(r.error.line).not.toBeNull();
      expect(r.error.line).toBeGreaterThanOrEqual(4);
    }
  });
});

describe('loadConfig', () => {
  it('yields DEFAULTS and no errors with an empty environment and no files', () => {
    const cwd = makeTmpDir('harness-nogit');
    const env = { HARNESS_HOME: makeTmpDir('harness-home-empty') };
    const loaded = loadConfig({ cwd, env });
    expect(loaded.config).toEqual(DEFAULTS);
    expect(loaded.errors).toEqual([]);
    expect(loaded.layers.map((l) => [l.name, l.ok])).toEqual([['defaults', true], ['user', true], ['repo', true]]);
    expect(loaded.layers.find((l) => l.name === 'repo')!.file).toBeNull();
  });

  it('lets repo lists replace user lists while nested maps merge', () => {
    userFile(fixture('user.yaml'));
    const { cwd } = fakeRepo(fixture('repo.yaml'));
    const loaded = loadConfig({ cwd, env: process.env });
    expect(loaded.errors).toEqual([]);
    const repo = loaded.config.repos!['local/proj']!;
    expect(repo.tags).toEqual(['repo-tag']);
    expect(repo.base_branch).toBe('develop');
    expect(repo.commands).toEqual({ test: 'npm run test:ci', lint: 'npm run lint' });
    expect(repo.capabilities).toEqual({ browser_ui: true });
    expect(loaded.config.team!.path).toBe('~/vault-user');
    expect(loaded.config.protected_branches).toEqual(['main', 'develop']);
    expect(loaded.layers.find((l) => l.name === 'repo')!.file).toMatch(/\.harness\.yaml$/);
  });

  it('skips a user file with schema: 0 and points at migration', () => {
    const file = userFile(fixture('schema0.yaml'));
    const cwd = makeTmpDir('harness-nogit');
    const loaded = loadConfig({ cwd, env: process.env });
    expect(loaded.config.team).toEqual(DEFAULTS.team);
    expect(loaded.errors).toHaveLength(1);
    expect(loaded.errors[0]).toMatchObject({ file, path: 'schema' });
    expect(loaded.errors[0]!.message).toMatch(/migrat/i);
    expect(loaded.errors[0]!.line).toBe(1);
    expect(loaded.layers.find((l) => l.name === 'user')).toMatchObject({ ok: false, file });
  });

  it('reports an unknown repo key with a dotted path and the valid sibling keys', () => {
    const { cwd } = fakeRepo(fixture('unknown-key.yaml'));
    const loaded = loadConfig({ cwd, env: process.env });
    expect(loaded.errors).toHaveLength(1);
    const err = loaded.errors[0]!;
    expect(err.path).toBe('repos.x.bogus_key');
    expect(err.valid_keys).toContain('base_branch');
    expect(err.valid_keys).toContain('commands');
    expect(err.line).toBe(5);
    expect(err.file).toMatch(/\.harness\.yaml$/);
    expect(loaded.config.repos).toEqual(DEFAULTS.repos);
  });

  it('reports a type error with its path and line', () => {
    const { cwd } = fakeRepo(fixture('bad-type.yaml'));
    const loaded = loadConfig({ cwd, env: process.env });
    expect(loaded.errors).toHaveLength(1);
    expect(loaded.errors[0]).toMatchObject({ path: 'repos.x.base_branch', line: 4 });
    expect(loaded.errors[0]!.valid_keys).toContain('base_branch');
  });

  it('reports a yaml syntax error with a non-null line and skips the layer', () => {
    const file = userFile(fixture('syntax-error.yaml'));
    const cwd = makeTmpDir('harness-nogit');
    const loaded = loadConfig({ cwd, env: process.env });
    expect(loaded.errors).toHaveLength(1);
    expect(loaded.errors[0]!.file).toBe(file);
    expect(loaded.errors[0]!.line).not.toBeNull();
    expect(loaded.config).toEqual(DEFAULTS);
  });

  it('places kit fragments below the user layer', () => {
    userFile('schema: 1\nprotected_branches: [user-branch]\n');
    const cwd = makeTmpDir('harness-nogit');
    const loaded = loadConfig({
      cwd,
      env: process.env,
      kitFragments: [{ protected_branches: ['from-kit'], gates: { kit_gate: { severity: 'warn', requires: null } } }],
    });
    expect(loaded.errors).toEqual([]);
    expect(loaded.config.protected_branches).toEqual(['user-branch']);
    expect(loaded.config.gates).toEqual({ kit_gate: { severity: 'warn', requires: null } });
    expect(loaded.layers.map((l) => l.name)).toEqual(['defaults', 'kit', 'user', 'repo']);
  });

  it('falls back to HARNESS_HOME/.harness/config.yaml when HARNESS_CONFIG is unset', () => {
    const home = process.env.HARNESS_HOME!;
    fs.mkdirSync(path.join(home, '.harness'), { recursive: true });
    fs.writeFileSync(path.join(home, '.harness', 'config.yaml'), 'schema: 1\nkits: [home-kit]\n');
    const { HARNESS_CONFIG: _drop, ...env } = process.env;
    const loaded = loadConfig({ cwd: makeTmpDir('harness-nogit'), env });
    expect(loaded.config.kits).toEqual(['home-kit']);
  });
});

describe('team config', () => {
  it('team defaults load', () => {
    const cwd = makeTmpDir('harness-nogit');
    const loaded = loadConfig({ cwd, env: { HARNESS_HOME: makeTmpDir('harness-home-empty') } });
    expect(loaded.errors).toEqual([]);
    expect(loaded.config.team).toEqual({ remote: null, path: '~/.harness/team', poll_seconds: 30, stale_after_minutes: 120 });
    expect('store' in loaded.config).toBe(false);
    userFile('schema: 1\nteam:\n  remote: git@example.test:acme/harness-team.git\n  poll_seconds: 60\n');
    const merged = loadConfig({ cwd, env: process.env });
    expect(merged.errors).toEqual([]);
    expect(merged.config.team).toEqual({ remote: 'git@example.test:acme/harness-team.git', path: '~/.harness/team', poll_seconds: 60, stale_after_minutes: 120 });
  });

  it('store key reports a pointer error', () => {
    const file = userFile('schema: 1\nprotected_branches: [trunk]\nstore:\n  path: ~/old-vault\n');
    const loaded = loadConfig({ cwd: makeTmpDir('harness-nogit'), env: process.env });
    expect(loaded.errors).toHaveLength(1);
    expect(loaded.errors[0]).toMatchObject({ file, path: 'store', line: 3, message: '"store" was replaced by "team" (see README "Team setup")' });
    expect(loaded.layers.find((l) => l.name === 'user')).toMatchObject({ ok: false, file });
    expect(loaded.config.protected_branches).toEqual(DEFAULTS.protected_branches);
    const { cwd } = fakeRepo('schema: 1\nstore:\n  remote: null\n');
    const repo = loadConfig({ cwd, env: process.env });
    expect(repo.errors.map((e) => [e.path, e.message])).toContainEqual(['store', '"store" was replaced by "team" (see README "Team setup")']);
  });
});

describe('repos keys ignore letter case (R51)', () => {
  const TYPED = 'Example.TEST/Acme/Web';
  const NS = 'example.test/acme/web';

  it('merges kit, user and repo keys that differ only in case with the normal precedence', () => {
    userFile(`schema: 1\nrepos:\n  ${TYPED}:\n    base_branch: develop\n    commands: { test: user-test, lint: user-lint }\n`);
    const { cwd } = fakeRepo(`schema: 1\nrepos:\n  ${NS}:\n    commands: { test: repo-test }\n`);
    const kit = { repos: { 'example.test/ACME/web': { base_branch: 'kit', tags: ['kit-tag'] } } };
    const loaded = loadConfig({ cwd, env: process.env, kitFragments: [kit] });
    expect(loaded.errors).toEqual([]);
    expect(loaded.config.repos).toEqual({
      [NS]: { base_branch: 'develop', tags: ['kit-tag'], commands: { test: 'repo-test', lint: 'user-lint' } },
    });
  });

  it('canonicalizes the repo of a ticket rule', () => {
    userFile(`schema: 1\ntickets:\n  - { pattern: '^ABC-', repo: ${TYPED} }\n`);
    const loaded = loadConfig({ cwd: makeTmpDir('harness-nogit'), env: process.env });
    expect(loaded.config.tickets?.[0]?.repo).toBe(NS);
  });

  const duplicate = `repos:\n  ${NS}:\n    base_branch: main\n  ${TYPED}:\n    base_branch: trunk\n`;
  const bothKeys = new RegExp(`"${NS}".*"${TYPED}"`);

  it.each(['user', 'repo'] as const)('two such keys in the %s layer are an error for that layer', (layer) => {
    const text = `schema: 1\n${duplicate}`;
    const user = userFile(layer === 'user' ? text : 'schema: 1\nprotected_branches: [kept]\n');
    const { root, cwd } = fakeRepo(layer === 'repo' ? text : 'schema: 1\nprotected_branches: [kept]\n');
    const file = layer === 'user' ? user : path.join(root, '.harness.yaml');
    const loaded = loadConfig({ cwd, env: process.env });
    expect(loaded.errors).toEqual([expect.objectContaining({ file, path: `repos.${TYPED}`, line: 5, message: expect.stringMatching(bothKeys) })]);
    expect(loaded.layers.find((l) => l.name === layer)).toMatchObject({ ok: false, file });
    expect(loaded.config.repos).toEqual({});
    expect(loaded.config.protected_branches).toEqual(['kept']);
  });

  it('two such keys in a kit fragment are an error for that fragment', () => {
    const kit = { repos: { [NS]: {}, [TYPED]: {} } };
    const loaded = loadConfig({ cwd: makeTmpDir('harness-nogit'), env: process.env, kitFragments: [kit] });
    expect(loaded.errors).toEqual([expect.objectContaining({ file: 'kit-fragment-1', message: expect.stringMatching(bothKeys) })]);
    expect(loaded.layers.find((l) => l.name === 'kit')).toMatchObject({ ok: false });
  });

  it('two such keys in a kit on disk name the kit file and line, not a missing kit', () => {
    const kits = makeTmpDir('harness-kits-case');
    fs.mkdirSync(path.join(kits, 'dup'));
    const file = path.join(kits, 'dup', 'kit.yaml');
    fs.writeFileSync(file, duplicate);
    userFile('schema: 1\nkits: [dup]\n');
    const loaded = loadConfig({ cwd: makeTmpDir('harness-nogit'), env: { ...process.env, HARNESS_KIT_PATHS: kits } });
    expect(loaded.errors).toEqual([expect.objectContaining({ file, line: 4, message: expect.stringMatching(bothKeys) })]);
    expect(loaded.config.repos).toEqual({});
  });
});
