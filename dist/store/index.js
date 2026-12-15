import fs from 'node:fs';
import path from 'node:path';
import { isSafeId } from './local.js';
import { readEvents, storeHead } from './log.js';
import { cacheRoot } from './paths.js';
import { replayUnit } from './replay.js';
import { readSharedDoc } from './workdir.js';
export const INDEX_SCHEMA = 1;
const STOPWORDS = new Set([
    'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'has', 'he', 'in', 'is', 'it', 'its', 'of', 'on',
    'or', 'that', 'the', 'to', 'was', 'were', 'will', 'with', 'we', 'this', 'these', 'those', 'not', 'but', 'so',
]);
/** Lowercase alphanumeric tokens, stopwords and one-character tokens dropped, order-preserving unique. */
export function tokenize(text) {
    const out = [];
    for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
        if (raw.length < 2 || STOPWORDS.has(raw) || out.includes(raw))
            continue;
        out.push(raw);
    }
    return out;
}
/** The digest index cache: `<cacheRoot>/digests.json`. Local only, never committed. */
export function indexPath(env = process.env) {
    return path.join(cacheRoot(env), 'digests.json');
}
function readCache(file) {
    try {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!Array.isArray(raw.entries) || typeof raw.store !== 'string')
            return null;
        return { schema: INDEX_SCHEMA, store: raw.store, head: typeof raw.head === 'string' ? raw.head : null, entries: raw.entries };
    }
    catch {
        return null;
    }
}
/**
 * The digest index for the store at `vault`, from the local cache when its
 * stamp matches the store's current head, else rebuilt from the store.
 */
export function readIndex(vault, env = process.env) {
    const cache = readCache(indexPath(env));
    const head = fs.existsSync(path.join(vault, '.git')) ? storeHead(vault) : null;
    if (cache && cache.store === path.resolve(vault) && cache.head === head)
        return { schema: INDEX_SCHEMA, entries: cache.entries };
    return rebuildIndex(vault, env);
}
export function entryFor(id, repo, digest, updatedAt) {
    return {
        id, repo, summary: digest.summary, decisions: digest.decisions, tags: digest.tags,
        tokens: tokenize([digest.summary, ...digest.decisions, ...digest.tags, id].join(' ')),
        updated_at: updatedAt,
    };
}
/** Term-overlap score: one point per query token found, two when it is a tag. */
export function searchIndex(index, query, opts = {}) {
    const terms = tokenize(query);
    if (!terms.length)
        return [];
    const hits = [];
    for (const e of index.entries) {
        if (opts.repo && e.repo !== opts.repo)
            continue;
        const tags = new Set(e.tags.map((t) => t.toLowerCase()));
        const matched = terms.filter((t) => e.tokens.includes(t) || tags.has(t));
        if (!matched.length)
            continue;
        const score = matched.reduce((n, t) => n + (tags.has(t) ? 2 : 1), 0);
        hits.push({ ...e, score, matched });
    }
    hits.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    return hits.slice(0, opts.limit ?? 10);
}
// ---- digest.md -------------------------------------------------------------------
export function renderDigest(id, digest) {
    const lines = [`# Digest: ${id}`, '', digest.summary.trim(), '', '## Decisions', ''];
    lines.push(...(digest.decisions.length ? digest.decisions.map((d) => `- ${d}`) : ['- none recorded']));
    lines.push('', '## Tags', '', digest.tags.length ? digest.tags.join(', ') : 'none', '');
    return lines.join('\n');
}
export function parseDigest(md) {
    const lines = md.split(/\r?\n/);
    const decisionsAt = lines.findIndex((l) => l.trim() === '## Decisions');
    const tagsAt = lines.findIndex((l) => l.trim() === '## Tags');
    const bodyStart = lines[0]?.startsWith('# ') ? 1 : 0;
    const summary = lines.slice(bodyStart, decisionsAt >= 0 ? decisionsAt : undefined).join('\n').trim();
    const decisions = decisionsAt >= 0
        ? lines.slice(decisionsAt + 1, tagsAt >= 0 ? tagsAt : undefined).map((l) => /^\s*-\s+(.+)$/.exec(l)?.[1]?.trim()).filter((d) => Boolean(d) && d !== 'none recorded')
        : [];
    const tagLine = tagsAt >= 0 ? lines.slice(tagsAt + 1).map((l) => l.trim()).find((l) => l.length > 0) ?? '' : '';
    const tags = tagLine && tagLine !== 'none' ? tagLine.split(',').map((t) => t.trim()).filter(Boolean) : [];
    return { summary, decisions, tags };
}
/**
 * Every unit in the store with a current `digest.md` doc: its namespace, id,
 * the doc's content and when it was written. Only units with a
 * `docs/digest.md` directory are replayed.
 */
export function findDigests(vault) {
    const out = [];
    const walk = (dir, segments) => {
        if (!fs.existsSync(dir))
            return;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            if (!entry.isDirectory() || entry.name === '.git')
                continue;
            const abs = path.join(dir, entry.name);
            if (entry.name === 'units') {
                for (const unit of fs.readdirSync(abs, { withFileTypes: true })) {
                    if (!unit.isDirectory() || !isSafeId(unit.name) || !fs.existsSync(path.join(abs, unit.name, 'docs', 'digest.md')))
                        continue;
                    // The unit's current digest.md is the doc its events last pinned.
                    const { events } = readEvents(vault, path.join(abs, unit.name, 'events'));
                    const { state } = replayUnit(events);
                    const rel = state?.docs?.['digest.md'];
                    const content = state ? readSharedDoc(vault, state, 'digest.md') : null;
                    const written = events.filter((e) => e.type === 'doc.written' && e.data.file === rel).at(-1);
                    if (content !== null && written)
                        out.push({ repo: segments.join('/'), id: unit.name, content, at: written.at });
                }
            }
            else {
                walk(abs, [...segments, entry.name]);
            }
        }
    };
    walk(vault, []);
    return out;
}
/** Rebuild the index from every unit's current digest.md doc and write the cache, stamped with the store head. */
export function rebuildIndex(vault, env = process.env) {
    const hasStore = fs.existsSync(path.join(vault, '.git'));
    const head = hasStore ? storeHead(vault) : null;
    const entries = hasStore
        ? findDigests(vault).map(({ repo, id, content, at }) => entryFor(id, repo, parseDigest(content), at))
        : [];
    entries.sort((a, b) => a.repo.localeCompare(b.repo) || a.id.localeCompare(b.id));
    const cache = { schema: INDEX_SCHEMA, store: path.resolve(vault), head, entries };
    const file = indexPath(env);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cache, null, 2) + '\n');
    fs.renameSync(tmp, file);
    return { schema: INDEX_SCHEMA, entries };
}
