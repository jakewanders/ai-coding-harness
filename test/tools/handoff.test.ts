import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { dispatch, type ToolContext } from '../../src/registry/tools.js';
import { loadUnit, note, record, withDocs } from '../../src/store/units.js';
import { readSharedDoc } from '../../src/store/workdir.js';
import type { Actor } from '../../src/team/identity.js';
import { execTool } from '../../src/tools/exec.js';
import { specTool } from '../../src/tools/spec.js';
import { unitTool } from '../../src/tools/unit.js';
import { confirmationOf } from '../helpers/claims.js';
import { stateOf } from '../helpers/units.js';
import { ada, bob, makeWorld, ok, startUnit, takeOver } from '../helpers/world.js';

// Two machines share one store (R41): each has its own working directory for the unit.

function machines() {
  const w = makeWorld();
  const on = (machine: string, actor: Actor) => (min = 0): ToolContext => ({
    ...w.as(actor, min),
    env: { ...w.base.env, HARNESS_LOCAL: path.join(process.env.HARNESS_HOME!, machine, 'local') },
  });
  const doc = (name = 'requirement.md') => readSharedDoc(w.base.vault, stateOf(w.as(ada), 'CL-1'), name);
  return { w, A: on('a', ada), B: on('b', bob), bobOnA: on('a', bob), doc };
}

const report = { action: 'report', id: 'CL-1', stage: 'define', outcome: 'done', summary: 's' };
const spec = (title: string) => ({ action: 'record', id: 'CL-1', title, body: `${title} body` });

/** Ada edits v1 and doesn't capture it, Bob takes over and writes v2, Ada takes the unit back. */
async function handedOff() {
  const m = machines();
  await startUnit(m.A(0));
  await ok(specTool, spec('v1'), m.A(0));
  const file = path.join(loadUnit(m.A(0), 'CL-1')!.dir, 'requirement.md');
  fs.appendFileSync(file, '\nada was here\n');
  await takeOver(m.B(1));
  await ok(specTool, spec('v2'), m.B(2));
  await takeOver(m.A(3));
  return { ...m, file, v2: m.doc()! };
}

describe('a handoff never silently overwrites the new version (I6)', () => {
  it('refuses, keeps both versions, and the stated way out works', async () => {
    const { w, A, doc, file, v2 } = await handedOff();
    expect(v2).toContain('v2');
    const head = w.head();
    const r = await dispatch(unitTool, report, A(4));
    expect(r.envelope.ok).toBe(false);
    expect(r.text).toContain('requirement.md');
    expect(r.text).toContain(file);
    expect(r.text).toMatch(/save .*delete .*`unit brief`.*reapply/is);
    expect(w.head()).toBe(head);
    expect(doc()).toBe(v2);
    expect(fs.readFileSync(file, 'utf8')).toContain('ada was here');

    fs.rmSync(file);
    await ok(unitTool, { action: 'brief', id: 'CL-1' }, A(5));
    expect(fs.readFileSync(file, 'utf8')).toBe(v2);
    fs.appendFileSync(file, '\nada was here\n');
    await ok(unitTool, report, A(6));
    expect(doc()).toBe(`${v2}\nada was here\n`);
  });

  it('a withDocs caller restores the edit on that refusal', async () => {
    const { w, A, doc, file, v2 } = await handedOff();
    const edited = fs.readFileSync(file, 'utf8');
    expect((await dispatch(specTool, spec('v3'), A(4))).envelope.ok).toBe(false);
    const unit = loadUnit(A(4), 'CL-1')!;
    expect(() => withDocs(unit.dir, { 'requirement.md': 'v3\n' }, () => record(A(4), unit, [note('v3')]))).toThrow(/requirement\.md/);
    expect(fs.readFileSync(file, 'utf8')).toBe(edited);
    expect(doc()).toBe(v2);
    expect(w.events('CL-1').at(-1)?.type).toBe('claim.taken');
  });

  it('judges the version that is current under the lock', async () => {
    const { A, B, doc } = machines();
    await startUnit(A(0));
    await ok(specTool, spec('v1'), A(0));
    const loadedAtV1 = loadUnit(A(0), 'CL-1')!;
    const v1 = doc();
    await takeOver(B(1));
    await ok(specTool, spec('v2'), B(2));
    const v2 = doc();
    await ok(unitTool, { action: 'release', id: 'CL-1' }, B(3));
    const { acknowledge } = (await ok(unitTool, { action: 'check', id: 'CL-1' }, A(4))).envelope.data as { acknowledge: string | null };
    expect(acknowledge).toBeNull();
    await ok(unitTool, { action: 'claim', id: 'CL-1' }, A(4));
    const file = path.join(loadedAtV1.dir, 'requirement.md');
    fs.writeFileSync(file, v1!); // as if the write below had started before the claim refreshed the copy
    const manifest = path.join(loadedAtV1.dir, '.materialized.json');
    fs.writeFileSync(manifest, JSON.stringify({}));
    expect(() => withDocs(loadedAtV1.dir, { 'requirement.md': 'late edit\n' }, () => record(A(5), loadedAtV1, [note('late')]))).toThrow(/requirement\.md/);
    expect(doc()).toBe(v2);
    expect(fs.readFileSync(file, 'utf8')).toBe(v1);
  });

  it('refuses before the command of exec run', async () => {
    const { A, w } = await handedOff();
    const marker = path.join(w.repo, 'ran');
    const r = await dispatch(execTool, { action: 'run', id: 'CL-1', command: `touch "${marker}"` }, A(4));
    expect(r.envelope.ok).toBe(false);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('with no known base, a different stored version wins', async () => {
    const { A, B, doc } = machines();
    await startUnit(A(0));
    const plan = path.join(loadUnit(A(0), 'CL-1')!.dir, 'plan.md');
    fs.writeFileSync(plan, 'ada plan\n');
    await takeOver(B(1));
    fs.writeFileSync(path.join(loadUnit(B(2), 'CL-1')!.dir, 'plan.md'), 'bob plan\n');
    await ok(unitTool, report, B(2));
    await takeOver(A(3));
    const r = await dispatch(unitTool, report, A(4));
    expect(r.envelope.ok).toBe(false);
    expect(r.text).toContain('plan.md');
    expect(doc('plan.md')).toBe('bob plan\n');
    expect(fs.readFileSync(plan, 'utf8')).toBe('ada plan\n');
  });

  it('a new doc is captured, and so is an edit of the current version by the next holder on that machine', async () => {
    const { A, bobOnA, doc } = machines();
    await startUnit(A(0));
    await ok(specTool, spec('v1'), A(0));
    const dir = loadUnit(A(0), 'CL-1')!.dir;
    fs.writeFileSync(path.join(dir, 'plan.md'), 'plan\n');
    fs.appendFileSync(path.join(dir, 'requirement.md'), 'edit\n');
    await takeOver(bobOnA(1));
    await ok(unitTool, report, bobOnA(2));
    expect(doc('plan.md')).toBe('plan\n');
    expect(doc()).toMatch(/edit\n$/);
  });

  it('answer is unaffected', async () => {
    const { A, doc, v2 } = await handedOff();
    await ok(unitTool, { action: 'answer', id: 'CL-1', answers: { q: 'a' } }, A(4));
    expect(doc()).toBe(v2);
  });

  it('someone without the claim gets the claim response first', async () => {
    const { bobOnA } = await handedOff();
    confirmationOf(await dispatch(unitTool, report, bobOnA(4)));
  });
});
