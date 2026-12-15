import { isUtf8 } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { isSafeId } from '../store/local.js';
import { isSafeNamespace } from '../store/paths.js';
import { storeEnv } from '../store/repo.js';
/**
 * Checks a range of commits fetched from the team remote before any of it lands in the store (R73). A team store
 * is teammate-controlled: one pushed `.gitattributes`, `.gitignore`, symlink or in-place edit would break or
 * corrupt every machine's writes and reads (closing review I1, m1, m2). Honest builds only ever add new files at
 * layout paths, so that is all this accepts.
 */
const TEAM_FILE = 'harness-team.yaml';
const FILE_SEGMENT = /^(?!\.)[A-Za-z0-9._-]+$/;
const GIT_META = /^\.git(?:attributes|ignore|modules)$/i;
const MAX_TEXT = 80;
/** Untrusted text from a teammate's commit, made safe to show: no control or format characters, capped. */
export function safeShow(text) {
    const clean = text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu, '').trim();
    return clean.length > MAX_TEXT ? `${clean.slice(0, MAX_TEXT - 1)}…` : clean;
}
/** A path from its raw bytes (held as latin1); null when it is not UTF-8, which no layout path can be. */
function decode(raw) {
    const bytes = Buffer.from(raw, 'latin1');
    return isUtf8(bytes) ? bytes.toString('utf8') : null;
}
/**
 * Whether `file` is a path the engine writes: an event or doc version of a unit, or a ledger event, under a
 * namespace the store accepts. A namespace may itself hold a `units` or `ledger` segment, so splits are tried left
 * to right; the first that lands in an `events` or `docs` folder decides.
 */
export function isLayoutPath(file) {
    const parts = file.split('/');
    // A namespace is a host and at least one more segment.
    for (let i = 2; i < parts.length - 2; i++) {
        const folder = parts[i];
        if (folder !== 'units' && folder !== 'ledger')
            continue;
        if (!isSafeNamespace(parts.slice(0, i).join('/')) || !isSafeId(parts[i + 1]))
            continue;
        const rest = parts.slice(i + 2);
        const last = rest.at(-1);
        if (!rest.every((seg) => FILE_SEGMENT.test(seg)))
            continue;
        if (rest.length === 2 && rest[0] === 'events' && last.endsWith('.json'))
            return true;
        // Docs as writers make them: `docs/<name>/<file>`, or `docs/reviews/<cycle>.json/<file>`.
        if (folder === 'units' && rest[0] === 'docs' && (rest.length === 3 || (rest.length === 4 && rest[1] === 'reviews')))
            return true;
        // Inside a stream's events or docs but not in its shape: never read as a deeper namespace's stream (findDigests
        // matches from the right, so a nested `units/<id>/docs` would show a phantom unit).
        if (rest[0] === 'events' || rest[0] === 'docs')
            return false;
    }
    return false;
}
/** Every folder prefix of a path: `a/b/c` gives `a` and `a/b`. */
function folders(file) {
    const parts = file.split('/');
    return parts.slice(1).map((_, i) => parts.slice(0, i + 1).join('/'));
}
function run(root, args) {
    const r = spawnSync('git', args, {
        cwd: root,
        maxBuffer: 256 * 1024 * 1024,
        env: { ...process.env, ...storeEnv(), GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
    });
    if (r.error)
        return { ok: false, out: Buffer.alloc(0), stderr: r.error.message };
    return { ok: r.status === 0, out: r.stdout ?? Buffer.alloc(0), stderr: (r.stderr ?? Buffer.alloc(0)).toString('utf8').trim() };
}
/** The commits in `base..up` (all of `up` when base is null), oldest first, each with its raw diff to its first parent. */
function incomingCommits(root, base, up) {
    const range = base ? [up, `^${base}`] : [up];
    const r = run(root, [
        'log', '--no-show-signature', '--reverse', '--topo-order', '--no-renames', '--root', '--raw', '--no-abbrev', '-z',
        '--format=%H%x09%P%x09%an <%ae>', ...range, '--',
    ]);
    if (!r.ok)
        throw new Error(`git log failed in ${root}: ${r.stderr}`);
    const out = [];
    const fields = r.out.toString('latin1').split('\0');
    for (let i = 0; i < fields.length; i++) {
        const field = fields[i].replace(/^\n+/, '');
        if (!field)
            continue;
        const raw = /^:(\d+) (\d+) [0-9a-f]+ [0-9a-f]+ ([A-Z])\d*$/.exec(field);
        const current = out.at(-1);
        if (raw && current) {
            const rawPath = fields[++i] ?? '';
            current.changes.push({ oldMode: raw[1], newMode: raw[2], status: raw[3], path: decode(rawPath), raw: rawPath });
            continue;
        }
        const header = /^([0-9a-f]{40,64})\t([0-9a-f ]*)\t([\s\S]*)$/.exec(field);
        if (!header)
            throw new Error(`git log in ${root}: unexpected output`);
        out.push({
            sha: header[1],
            parents: header[2].split(' ').filter(Boolean),
            author: decode(header[3]) ?? header[3],
            changes: [],
        });
    }
    return out;
}
/** Every path in `commit`'s tree, as committed (null when the store has no commits). */
function treePaths(root, commit) {
    if (!commit)
        return [];
    const r = run(root, ['ls-tree', '-r', '-z', '--name-only', '--full-tree', commit]);
    if (!r.ok)
        throw new Error(`git ls-tree failed in ${root}: ${r.stderr}`);
    return r.out.toString('latin1').split('\0').filter(Boolean).map((p) => decode(p) ?? p);
}
/**
 * Check every commit in `base..up` (every commit of `up` when base is null). Accepted: commits with one parent
 * (or a root commit), whose changes are all files added with mode 100644 at layout paths that are not already in
 * the store, whose folders and names never differ only in letter case from ones the store has. `harness-team.yaml` may only be added to a
 * store that has none. Anything else refuses the whole range, naming the first bad commit and its author.
 */
export function validateIncoming(root, base, up) {
    const commits = incomingCommits(root, base, up);
    const known = new Set(treePaths(root, base));
    const folderCase = new Map();
    for (const file of known)
        for (const f of [...folders(file), file])
            folderCase.set(f.toLowerCase(), f);
    for (const c of commits) {
        const refuse = (why) => ({
            ok: false,
            detail: `refused incoming commit ${c.sha.slice(0, 12)} by ${safeShow(c.author)}: ${why}. Nothing was applied; remove it from the team remote to sync again`,
        });
        if (c.parents.length > 1)
            return refuse('it is a merge commit');
        if (c.parents.length === 0 && base !== null)
            return refuse('it starts a new history');
        for (const ch of c.changes) {
            const shown = safeShow(ch.path ?? ch.raw);
            if (ch.path === null)
                return refuse(`a path is not UTF-8 (${shown})`);
            const file = ch.path;
            if (ch.status !== 'A')
                return refuse(ch.status === 'D' ? `it deletes ${shown}` : `it changes ${shown}`);
            if (file.split('/').some((seg) => GIT_META.test(seg)))
                return refuse(`it adds git metadata ${shown}`);
            if (ch.newMode !== '100644') {
                const kind = ch.newMode === '120000' ? 'a symbolic link' : ch.newMode === '160000' ? 'a submodule' : `a file with mode ${ch.newMode}`;
                return refuse(`it adds ${kind} at ${shown}`);
            }
            if (known.has(file))
                return refuse(`it adds ${shown}, which the store already has`);
            if (file === TEAM_FILE) {
                if (base !== null)
                    return refuse(`it adds ${TEAM_FILE} to a store that has one`);
            }
            else if (!isLayoutPath(file)) {
                return refuse(`${shown} is not where the team store keeps events or docs`);
            }
            for (const f of [...folders(file), file]) {
                const seen = folderCase.get(f.toLowerCase());
                if (seen !== undefined && seen !== f)
                    return refuse(`${safeShow(f)} differs only in letter case from ${safeShow(seen)}, which the store has`);
                folderCase.set(f.toLowerCase(), f);
            }
            known.add(file);
        }
    }
    return { ok: true, commits: commits.length };
}
