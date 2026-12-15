import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config/load.js';
import { loadKit } from '../../src/kits/manifest.js';
import { dispatch } from '../../src/registry/tools.js';
import { createServer, makeContext } from '../../src/server.js';
import { systemTool } from '../../src/tools/system.js';
import { makeCtx, repoRoot } from '../helpers/ctx.js';
import { makeRepo } from '../helpers/git.js';
import { makeTmpDir } from '../helpers/tmp.js';

/** A kit root holding `broken` with the given files, plus a repo that asks for `broken` and `absent`. */
function setup(files: Record<string, string>) {
  const root = makeTmpDir('harness-kits-invalid');
  fs.mkdirSync(path.join(root, 'broken'), { recursive: true });
  for (const [rel, text] of Object.entries(files)) fs.writeFileSync(path.join(root, 'broken', rel), text);
  const repo = makeRepo({ 'README.md': 'x', '.harness.yaml': 'schema: 1\nkits: [broken, absent]\n' });
  const env = { ...process.env, HARNESS_KIT_PATHS: root };
  return { root, repo, env };
}

const CASES: Array<[string, Record<string, string>, string, RegExp]> = [
  ['an invalid kit.yaml', { 'kit.yaml': 'bogus_key: 1\n' }, 'kit.yaml', /bogus_key/],
  ['malformed YAML in kit.yaml', { 'kit.yaml': 'a: [\n' }, 'kit.yaml', /YAML syntax error/],
  ['malformed YAML in rules.yaml', { 'kit.yaml': 'kits: []\n', 'rules.yaml': 'a: [\n' }, 'rules.yaml', /YAML syntax error/],
];

describe('invalid kits are reported apart from missing ones', () => {
  it('loadKit returns an error with file and line for malformed rules.yaml instead of throwing', () => {
    const { root } = setup({ 'kit.yaml': 'kits: []\n', 'rules.yaml': 'a: [\n' });
    const r = loadKit(path.join(root, 'broken'));
    expect('error' in r).toBe(true);
    if ('error' in r) {
      expect(r.error.file).toBe(path.join(root, 'broken', 'rules.yaml'));
      expect(r.error.message).toMatch(/YAML syntax error/);
      expect(r.error.line).not.toBeNull();
    }
  });

  for (const [label, files, file, reason] of CASES) {
    it(`separates ${label} from an absent kit in loadConfig and system kits`, async () => {
      const { root, repo, env } = setup(files);
      const loaded = loadConfig({ cwd: repo, env, pluginRoot: repoRoot });
      expect(loaded.missingKits).toEqual(['absent']);
      expect(loaded.invalidKits.map((k) => k.name)).toEqual(['broken']);
      expect(loaded.invalidKits[0]!.error.file).toBe(path.join(root, 'broken', file));
      expect(loaded.invalidKits[0]!.error.message).toMatch(reason);
      const kits = await dispatch(systemTool, { action: 'kits' }, makeCtx({ cwd: repo, env, config: loaded }));
      expect(kits.envelope.ok).toBe(false);
      expect(kits.text).toMatch(/^Missing: absent \(not found on the kit search path\)\.$/m);
      expect(kits.text).toMatch(/^Invalid: broken \(.*\): .+$/m);
      expect(kits.text).toContain(path.join(root, 'broken', file));
      expect(kits.text).not.toMatch(/Missing: .*broken/);
      expect(kits.envelope.data).toMatchObject({ missing: ['absent'], invalid: [{ name: 'broken', file: path.join(root, 'broken', file) }] });
    });
  }

  it('reports an absent kit as missing only', async () => {
    const repo = makeRepo({ 'README.md': 'x', '.harness.yaml': 'schema: 1\nkits: [absent]\n' });
    const env = { ...process.env, HARNESS_KIT_PATHS: makeTmpDir('harness-kits-empty') };
    const loaded = loadConfig({ cwd: repo, env, pluginRoot: repoRoot });
    expect(loaded.missingKits).toEqual(['absent']);
    expect(loaded.invalidKits).toEqual([]);
    const kits = await dispatch(systemTool, { action: 'kits' }, makeCtx({ cwd: repo, env, config: loaded }));
    expect(kits.text).not.toContain('Invalid:');
    expect(kits.envelope.data).toMatchObject({ missing: ['absent'], invalid: [] });
  });

  for (const [label, files] of CASES) {
    it(`starts the server with ${label}`, async () => {
      const { repo, env } = setup(files);
      const server = createServer(makeContext(repo, env));
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await server.connect(serverTransport);
      const client = new Client({ name: 'test-client', version: '0.0.0' });
      await client.connect(clientTransport);
      try {
        const r = await client.callTool({ name: 'system', arguments: { action: 'kits' } });
        expect((r.content as Array<{ text: string }>)[0]!.text).toContain('Invalid: broken');
      } finally {
        await client.close();
        await server.close();
      }
    });
  }

  it('the built server process exits 0 with a bad kit in each file', () => {
    for (const [label, files] of CASES) {
      const { repo, env } = setup(files);
      const r = spawnSync(process.execPath, [path.join(repoRoot, 'dist', 'server.js')], { cwd: repo, input: '', encoding: 'utf8', env, timeout: 30_000 });
      expect(r.status, `${label}: ${r.stderr}`).toBe(0);
    }
  });
});
