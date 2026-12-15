import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { repoRoot } from '../helpers/ctx.js';
import { makeRepo } from '../helpers/git.js';
import { makeTmpDir } from '../helpers/tmp.js';

const guard = path.join(repoRoot, 'hooks', 'guard.mjs');

/** A checkout on main asking for a kit whose rules.yaml is malformed YAML. */
function badKitRepo() {
  const kits = makeTmpDir('harness-hook-kits');
  fs.mkdirSync(path.join(kits, 'broken'), { recursive: true });
  fs.writeFileSync(path.join(kits, 'broken', 'kit.yaml'), 'kits: []\n');
  fs.writeFileSync(path.join(kits, 'broken', 'rules.yaml'), 'a: [\n');
  const repo = makeRepo({ 'README.md': 'x\n', '.harness.yaml': 'schema: 1\nkits: [broken]\n' });
  return { repo, env: { ...process.env, HARNESS_KIT_PATHS: kits } };
}

function run(command: string, cwd: string, env: NodeJS.ProcessEnv) {
  const r = spawnSync(process.execPath, [guard, 'pre-bash'], { input: JSON.stringify({ tool_input: { command }, cwd }), encoding: 'utf8', env, timeout: 30_000 });
  return { status: r.status, out: r.stdout + r.stderr };
}

describe('hooks with a malformed kit (R59)', () => {
  it('still run their guards: a push to main is blocked by the branch guard, with no stack trace', () => {
    const { repo, env } = badKitRepo();
    const r = run('git push origin main', repo, env);
    expect(r.status).toBe(2);
    expect(r.out).toContain('push to protected branch "main" refused');
    expect(r.out).not.toMatch(/harness hook failed|YAMLParseError|\n\s+at /);
  });

  it('let a harmless command through without a failure warning', () => {
    const { repo, env } = badKitRepo();
    const r = run('git status', repo, env);
    expect(r.status).toBe(0);
    expect(r.out).not.toMatch(/harness hook failed|YAMLParseError/);
  });
});
