import { describe, expect, it } from 'vitest';
import { dataItems, screenOutgoing } from '../../src/store/screen.js';

const PEM_LINE = '-----BEGIN RSA PRIVATE KEY-----';

describe('screenOutgoing', () => {
  it('screen flags an email address in a run summary', () => {
    const r = screenOutgoing([{ where: 'run.recorded data.run.summary', text: 'failed for jane.doe@acme.io', kind: 'data' }]);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toContain('run.recorded data.run.summary');
    expect(r.findings[0]).toContain('email');
    expect(r.findings[0]).not.toContain('jane.doe');
  });

  it('screen allows an email in a requirement doc', () => {
    expect(screenOutgoing([{ where: 'doc requirement.md', text: 'Contact: jane.doe@acme.io', kind: 'doc' }])).toEqual({ ok: true });
  });

  it('screen flags a private key in a doc', () => {
    const r = screenOutgoing([{ where: 'doc plan.md', text: `notes\n${PEM_LINE}\nMIIE...`, kind: 'doc' }]);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.findings[0]).toContain('doc plan.md');
    expect(r.findings[0]).toContain('private key');
  });

  it('flags a key assignment in data without echoing the secret', () => {
    const secret = 'sk_live_abcdefghijklmnopqrstuvwxyz';
    const r = screenOutgoing([{ where: 'history.note data.text', text: `api_key = ${secret}`, kind: 'data' }]);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.findings.join(' ')).not.toContain(secret);
  });

  it('flags a long token only when a key word is on the same line', () => {
    const token = 'a'.repeat(20) + 'B'.repeat(24);
    expect(screenOutgoing([{ where: 'd', text: `the token\n${token}`, kind: 'doc' }]).ok).toBe(true);
    expect(screenOutgoing([{ where: 'd', text: `the token ${token}`, kind: 'doc' }]).ok).toBe(false);
  });

  it('allows a commit sha and an ssh remote in data', () => {
    const sha = 'f'.repeat(40);
    expect(screenOutgoing([
      { where: 'commit', text: sha, kind: 'data' },
      { where: 'source', text: 'git@github.com:acme/web.git', kind: 'data' },
    ])).toEqual({ ok: true });
  });
});

describe('screen keyed secrets', () => {
  it('screen flags a token stored under a key-word key', () => {
    const r = screenOutgoing(dataItems('evidence.recorded', { payload: { token: 'A1b2'.repeat(11) + 'z' } }));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.findings.join(' ')).toContain('payload.token');
    expect(r.findings.join(' ')).not.toContain('A1b2A1b2');
  });

  it('screen flags a field/value credential pair', () => {
    const r = screenOutgoing(dataItems('evidence.recorded', { payload: { field: 'api_key', value: 'sk_live_abcdefghijklmnopqrstuvwxyz' } }));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.findings.join(' ')).not.toContain('sk_live');
  });

  it('allows ordinary keyed prose and a sha next to a key-word field', () => {
    expect(screenOutgoing(dataItems('x', { commit: { sha: 'f'.repeat(40), message: 'fix token refresh' } })).ok).toBe(true);
    expect(screenOutgoing(dataItems('x', { answers: { 'which key to use?': 'the staging one' } })).ok).toBe(true);
  });
});
