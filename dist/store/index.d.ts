/** Version of the digest cache; a cache of any other version is rebuilt (R56). 2: digests found by their shape. */
export declare const INDEX_SCHEMA = 2;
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
export interface Digest {
    summary: string;
    decisions: string[];
    tags: string[];
}
/** Lowercase alphanumeric tokens, stopwords and one-character tokens dropped, order-preserving unique. */
export declare function tokenize(text: string): string[];
/** The digest index cache: `<cacheRoot>/digests.json`. Local only, never committed. */
export declare function indexPath(env?: NodeJS.ProcessEnv): string;
/**
 * The digest index for the store at `vault`, from the local cache when its
 * stamp matches the store's current head, else rebuilt from the store.
 */
export declare function readIndex(vault: string, env?: NodeJS.ProcessEnv): DigestIndex;
export declare function entryFor(id: string, repo: string, digest: Digest, updatedAt: string): DigestEntry;
export interface SearchHit extends DigestEntry {
    score: number;
    matched: string[];
}
/** Term-overlap score: one point per query token found, two when it is a tag. */
export declare function searchIndex(index: DigestIndex, query: string, opts?: {
    repo?: string;
    limit?: number;
}): SearchHit[];
export declare function renderDigest(id: string, digest: Digest): string;
export declare function parseDigest(md: string): Digest;
/**
 * Every unit in the store with a current `digest.md` doc: its namespace, id,
 * the doc's content and when it was written. A unit is found by its whole
 * shape, a tracked `<ns>/units/<id>/docs/digest.md/<file>` beside a tracked
 * `<ns>/units/<id>/events/<file>.json` (R56), matched from the right of the
 * path, so a namespace with a segment named `units` (`example.com/acme/units`,
 * `units/units`) is never mistaken for a unit container. One `git ls-files`
 * finds them all; only those units are replayed.
 */
export declare function findDigests(vault: string): Array<{
    repo: string;
    id: string;
    content: string;
    at: string;
}>;
/** Rebuild the index from every unit's current digest.md doc and write the cache, stamped with the store head. */
export declare function rebuildIndex(vault: string, env?: NodeJS.ProcessEnv): DigestIndex;
