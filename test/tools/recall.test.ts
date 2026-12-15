import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { dispatch } from '../../src/registry/tools.js';
import { indexPath, readIndex, renderDigest, tokenize } from '../../src/store/index.js';
import { storeHead } from '../../src/store/log.js';
import { cacheRoot } from '../../src/store/paths.js';
import { record, withDocs } from '../../src/store/units.js';
import { digestTool } from '../../src/tools/digest.js';
import { recallTool } from '../../src/tools/recall.js';
import { unitTool } from '../../src/tools/unit.js';
import { startAnother } from '../helpers/claims.js';
import { makeCtx } from '../helpers/ctx.js';
import { makeRepo, runGit } from '../helpers/git.js';
import { loaded, unitDirFor } from '../helpers/units.js';

async function seeded() {
  const ctx = makeCtx({ cwd: makeRepo({ 'README.md': 'x' }) });
  await dispatch(unitTool, { action: 'start', source: 'ticket', ref: 'RC-1' }, ctx);
  await startAnother(ctx, { source: 'ticket', ref: 'RC-2' });
  await dispatch(digestTool, { action: 'write', id: 'RC-1', summary: 'Login redirect fixed.', decisions: ['Switched to a streaming CSV writer for exports'], tags: ['auth'] }, ctx);
  await dispatch(digestTool, { action: 'write', id: 'RC-2', summary: 'Rate limiting added to the API.', decisions: ['Token bucket per client'], tags: ['api'] }, ctx);
  return ctx;
}

describe('tokenize', () => {
  it('lowercases, splits on non-alphanumerics, drops stopwords and short tokens, dedupes', () => {
    expect(tokenize('The Streaming CSV-writer, for the exports!')).toEqual(['streaming', 'csv', 'writer', 'exports']);
    expect(tokenize('')).toEqual([]);
  });
});

describe('recall search', () => {
  it('finds a unit by a decision keyword and ranks by overlap', async () => {
    const ctx = await seeded();
    const r = await dispatch(recallTool, { action: 'search', query: 'streaming csv' }, ctx);
    expect(r.envelope.ok).toBe(true);
    const hits = (r.envelope.data as { hits: Array<{ id: string; score: number }> }).hits;
    expect(hits[0]!.id).toBe('RC-1');
    expect(hits[0]!.score).toBeGreaterThan(0);
    expect(hits.some((h) => h.id === 'RC-2')).toBe(false);
    const both = await dispatch(recallTool, { action: 'search', query: 'token bucket redirect' }, ctx);
    expect((both.envelope.data as { hits: Array<{ id: string }> }).hits.map((h) => h.id).sort()).toEqual(['RC-1', 'RC-2']);
    const limited = await dispatch(recallTool, { action: 'search', query: 'token bucket redirect', limit: 1 }, ctx);
    expect((limited.envelope.data as { hits: unknown[] }).hits).toHaveLength(1);
    const none = await dispatch(recallTool, { action: 'search', query: 'kubernetes' }, ctx);
    expect((none.envelope.data as { hits: unknown[] }).hits).toEqual([]);
    expect(none.text).toMatch(/no matches/i);
  });

  it('filters by repo namespace', async () => {
    const ctx = await seeded();
    const other = await dispatch(recallTool, { action: 'search', query: 'redirect', repo: 'local/elsewhere' }, ctx);
    expect((other.envelope.data as { hits: unknown[] }).hits).toEqual([]);
  });

  it('matches on tags too', async () => {
    const ctx = await seeded();
    const r = await dispatch(recallTool, { action: 'search', query: 'auth' }, ctx);
    expect((r.envelope.data as { hits: Array<{ id: string }> }).hits.map((h) => h.id)).toEqual(['RC-1']);
  });
});

describe('recall reindex', () => {
  it('rebuilds the index from digest.md docs after the cache is deleted', async () => {
    const ctx = await seeded();
    await dispatch(recallTool, { action: 'search', query: 'redirect' }, ctx);
    fs.rmSync(indexPath(ctx.env));
    const r = await dispatch(recallTool, { action: 'reindex' }, ctx);
    expect(r.envelope.ok).toBe(true);
    expect(r.envelope.data).toMatchObject({ indexed: 2 });
    const entries = readIndex(ctx.vault, ctx.env).entries;
    expect(entries.map((e) => e.id).sort()).toEqual(['RC-1', 'RC-2']);
    expect(entries.find((e) => e.id === 'RC-1')!.decisions).toEqual(['Switched to a streaming CSV writer for exports']);
    const again = await dispatch(recallTool, { action: 'search', query: 'streaming' }, ctx);
    expect((again.envelope.data as { hits: Array<{ id: string }> }).hits[0]!.id).toBe('RC-1');
    expect(fs.existsSync(path.join(unitDirFor(ctx, 'RC-1'), 'digest.md'))).toBe(true);
  });
});

describe('digest index cache', () => {
  it('digest index rebuilds after head changes', async () => {
    const ctx = await seeded();
    await dispatch(recallTool, { action: 'search', query: 'redirect' }, ctx);
    const file = indexPath(ctx.env);
    expect(file).toBe(path.join(cacheRoot(ctx.env), 'digests.json'));
    expect(file.startsWith(ctx.vault + path.sep)).toBe(false);
    expect(fs.existsSync(path.join(ctx.vault, 'index'))).toBe(false);
    const stamp = () => (JSON.parse(fs.readFileSync(file, 'utf8')) as { head: string }).head;
    expect(stamp()).toBe(storeHead(ctx.vault));

    // A stamp that matches the head is trusted as is.
    const cached = JSON.parse(fs.readFileSync(file, 'utf8')) as { entries: Array<{ summary: string }> };
    cached.entries[0]!.summary = 'from the cache';
    fs.writeFileSync(file, JSON.stringify(cached));
    expect(readIndex(ctx.vault, ctx.env).entries[0]!.summary).toBe('from the cache');

    // A digest that lands without going through the digest tool (a teammate's commit) moves the head.
    const unit = loaded(ctx, 'RC-2');
    withDocs(unit.dir, { 'digest.md': renderDigest('RC-2', { summary: 'Kubernetes rollout.', decisions: [], tags: ['infra'] }) }, () => record(ctx, unit, []));
    expect(storeHead(ctx.vault)).not.toBe(stamp());
    const r = await dispatch(recallTool, { action: 'search', query: 'kubernetes' }, ctx);
    expect((r.envelope.data as { hits: Array<{ id: string }> }).hits.map((h) => h.id)).toEqual(['RC-2']);
    expect(stamp()).toBe(storeHead(ctx.vault));
    expect(readIndex(ctx.vault, ctx.env).entries.map((e) => e.summary)).not.toContain('from the cache');
  });

  it('is never committed to the store', async () => {
    const ctx = await seeded();
    await dispatch(recallTool, { action: 'search', query: 'redirect' }, ctx);
    expect(runGit(['status', '--porcelain'], ctx.vault)).toBe('');
    expect(runGit(['ls-files'], ctx.vault)).not.toMatch(/digests\.json/);
  });
});
