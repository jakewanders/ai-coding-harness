import fs from 'node:fs';
import path from 'node:path';
import { isSafeId, isSafeNamespace } from './local.js';
import { readEvents, storeHead, trackedFiles } from './log.js';
import { cacheRoot } from './paths.js';
import { replayUnit } from './replay.js';
import { readSharedDoc } from './workdir.js';

/** Version of the digest cache; a cache of any other version is rebuilt (R56). 2: digests found by their shape. */
export const INDEX_SCHEMA = 2;

export interface DigestEntry {
  id: string;
  repo: string;
  summary: string;
  decisions: string[];
  tags: string[];
  tokens: string[];
  updated_at: string;
}

export interface DigestIndex {
  schema: typeof INDEX_SCHEMA;
  entries: DigestEntry[];
}

/** The cache file: the index plus the store it was built from and that store's head. */
interface IndexCache extends DigestIndex {
  store: string;
  head: string | null;
}

export interface Digest {
  summary: string;
  decisions: string[];
  tags: string[];
}

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'has', 'he', 'in', 'is', 'it', 'its', 'of', 'on',
  'or', 'that', 'the', 'to', 'was', 'were', 'will', 'with', 'we', 'this', 'these', 'those', 'not', 'but', 'so',
]);

/** Lowercase alphanumeric tokens, stopwords and one-character tokens dropped, order-preserving unique. */
export function tokenize(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (raw.length < 2 || STOPWORDS.has(raw) || out.includes(raw)) continue;
    out.push(raw);
  }
  return out;
}

/** The digest index cache: `<cacheRoot>/digests.json`. Local only, never committed. */
export function indexPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(cacheRoot(env), 'digests.json');
}

function readCache(file: string): IndexCache | null {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Omit<IndexCache, 'schema'>> & { schema?: unknown };
    if (raw.schema !== INDEX_SCHEMA || !Array.isArray(raw.entries) || typeof raw.store !== 'string') return null;
    return { schema: INDEX_SCHEMA, store: raw.store, head: typeof raw.head === 'string' ? raw.head : null, entries: raw.entries };
  } catch {
    return null;
  }
}

/**
 * The digest index for the store at `vault`, from the local cache when its
 * stamp matches the store's current head, else rebuilt from the store.
 */
export function readIndex(vault: string, env: NodeJS.ProcessEnv = process.env): DigestIndex {
  const cache = readCache(indexPath(env));
  const head = fs.existsSync(path.join(vault, '.git')) ? storeHead(vault) : null;
  if (cache && cache.store === path.resolve(vault) && cache.head === head) return { schema: INDEX_SCHEMA, entries: cache.entries };
  return rebuildIndex(vault, env);
}

export function entryFor(id: string, repo: string, digest: Digest, updatedAt: string): DigestEntry {
  return {
    id, repo, summary: digest.summary, decisions: digest.decisions, tags: digest.tags,
    tokens: tokenize([digest.summary, ...digest.decisions, ...digest.tags, id].join(' ')),
    updated_at: updatedAt,
  };
}

export interface SearchHit extends DigestEntry {
  score: number;
  matched: string[];
}

/** Term-overlap score: one point per query token found, two when it is a tag. */
export function searchIndex(index: DigestIndex, query: string, opts: { repo?: string; limit?: number } = {}): SearchHit[] {
  const terms = tokenize(query);
  if (!terms.length) return [];
  const hits: SearchHit[] = [];
  for (const e of index.entries) {
    if (opts.repo && e.repo !== opts.repo) continue;
    const tags = new Set(e.tags.map((t) => t.toLowerCase()));
    const matched = terms.filter((t) => e.tokens.includes(t) || tags.has(t));
    if (!matched.length) continue;
    const score = matched.reduce((n, t) => n + (tags.has(t) ? 2 : 1), 0);
    hits.push({ ...e, score, matched });
  }
  hits.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return hits.slice(0, opts.limit ?? 10);
}

// ---- digest.md -------------------------------------------------------------------

export function renderDigest(id: string, digest: Digest): string {
  const lines = [`# Digest: ${id}`, '', digest.summary.trim(), '', '## Decisions', ''];
  lines.push(...(digest.decisions.length ? digest.decisions.map((d) => `- ${d}`) : ['- none recorded']));
  lines.push('', '## Tags', '', digest.tags.length ? digest.tags.join(', ') : 'none', '');
  return lines.join('\n');
}

export function parseDigest(md: string): Digest {
  const lines = md.split(/\r?\n/);
  const decisionsAt = lines.findIndex((l) => l.trim() === '## Decisions');
  const tagsAt = lines.findIndex((l) => l.trim() === '## Tags');
  const bodyStart = lines[0]?.startsWith('# ') ? 1 : 0;
  const summary = lines.slice(bodyStart, decisionsAt >= 0 ? decisionsAt : undefined).join('\n').trim();
  const decisions = decisionsAt >= 0
    ? lines.slice(decisionsAt + 1, tagsAt >= 0 ? tagsAt : undefined).map((l) => /^\s*-\s+(.+)$/.exec(l)?.[1]?.trim()).filter((d): d is string => Boolean(d) && d !== 'none recorded')
    : [];
  const tagLine = tagsAt >= 0 ? lines.slice(tagsAt + 1).map((l) => l.trim()).find((l) => l.length > 0) ?? '' : '';
  const tags = tagLine && tagLine !== 'none' ? tagLine.split(',').map((t) => t.trim()).filter(Boolean) : [];
  return { summary, decisions, tags };
}

/**
 * Every unit in the store with a current `digest.md` doc: its namespace, id,
 * the doc's content and when it was written. A unit is found by its whole
 * shape, a tracked `<ns>/units/<id>/docs/digest.md/<file>` beside a tracked
 * `<ns>/units/<id>/events/<file>.json` (R56), matched from the right of the
 * path, so a namespace with a segment named `units` (`example.com/acme/units`,
 * `units/units`) is never mistaken for a unit container. One `git ls-files`
 * finds them all; only those units are replayed.
 */
export function findDigests(vault: string): Array<{ repo: string; id: string; content: string; at: string }> {
  const out: Array<{ repo: string; id: string; content: string; at: string }> = [];
  // Only a store's own git: a folder without one is no store, and git would list an enclosing checkout's files.
  if (!fs.existsSync(path.join(vault, '.git'))) return out;
  const digests = new Map<string, { repo: string; id: string }>();
  const withEvents = new Set<string>();
  for (const file of trackedFiles(vault)) {
    // Greedy `(.+)`: the last `/units/` in the path is the container, as the layout puts it.
    const doc = /^(.+)\/units\/([^/]+)\/docs\/digest\.md\/[^/]+$/.exec(file);
    if (doc) digests.set(`${doc[1]}/units/${doc[2]}`, { repo: doc[1]!, id: doc[2]! });
    const ev = /^(.+\/units\/[^/]+)\/events\/[^/]+\.json$/.exec(file);
    if (ev) withEvents.add(ev[1]!);
  }
  for (const [unitPath, { repo, id }] of digests) {
    if (!withEvents.has(unitPath) || !isSafeNamespace(repo) || !isSafeId(id)) continue;
    const digest = unitDigest(vault, path.join(vault, unitPath), repo, id);
    if (digest) out.push({ repo, id, ...digest });
  }
  return out;
}

/** The current digest.md of the unit at `dir`: the doc its events last pinned, and when it was written. */
function unitDigest(vault: string, dir: string, repo: string, unit: string): { content: string; at: string } | null {
  const { events } = readEvents(vault, path.join(dir, 'events'));
  const { state } = replayUnit(events, { repo, unit });
  const rel = state?.docs?.['digest.md'];
  const content = state ? readSharedDoc(vault, state, 'digest.md') : null;
  const written = events.filter((e) => e.type === 'doc.written' && (e.data as { file?: string }).file === rel).at(-1);
  return content !== null && written ? { content, at: written.at } : null;
}

/** Rebuild the index from every unit's current digest.md doc and write the cache, stamped with the store head. */
export function rebuildIndex(vault: string, env: NodeJS.ProcessEnv = process.env): DigestIndex {
  const hasStore = fs.existsSync(path.join(vault, '.git'));
  const head = hasStore ? storeHead(vault) : null;
  const entries = hasStore
    ? findDigests(vault).map(({ repo, id, content, at }) => entryFor(id, repo, parseDigest(content), at))
    : [];
  entries.sort((a, b) => a.repo.localeCompare(b.repo) || a.id.localeCompare(b.id));
  const cache: IndexCache = { schema: INDEX_SCHEMA, store: path.resolve(vault), head, entries };
  const file = indexPath(env);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cache, null, 2) + '\n');
  fs.renameSync(tmp, file);
  return { schema: INDEX_SCHEMA, entries };
}
