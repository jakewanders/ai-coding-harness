# TODO

Open items from the team collaboration work on `feat/team-collaboration`.
Nothing on this branch has been pushed.

## Status, 9:40 AM EST, Tue Dec 15, 2026 (end of overnight run 6)

Every task in the plan is done (Tasks 1-23), reviewed task by task, then reviewed as a whole branch (`619e4d3..c57fd75`). One fix wave followed (`074f1f2`, `eb3a580`), and its re-review is clean. Verified from a clean clone at `eb3a580`: 1,516 tests pass, `dist/` is fresh, and a two-machine end-to-end run passed 8 of 8. Nothing has been pushed or merged.

For Jake:
- [ ] Read the decisions made overnight: rulings R54-R93, in the ledger's "Run 6" section, each with why and its cost if wrong. The morning message summarizes them.
- [ ] Decide R93: after a takeover, the old holder's writes are accepted for up to 15 s on a stale clone.
- [ ] Decide what to do with the branch: push, open a PR, or keep it local.
- [ ] Optional polish left out of scope: a `harness doctor` CLI, setting the team name on init, `system infer` in team mode, re-capturing the README worked example, and the deferred minors in the ledger.
- [ ] Still open from before: EI4 (unused config keys).

## Status, 3:10 AM EST, Tue Dec 15, 2026 (overnight run 6)

Phase 2 is closed at `76ee45e`. Jake delegated every open decision; each one is a ruling (R54-R74) in the ledger with its reason and its cost if wrong.

| Item | Fixed in | Ruling |
|---|---|---|
| Issue 1, secrets in remote URLs | `18653f6`, `305d4ce`, `a6b0b1a`, `849eace` | R54, R71 (unusual remotes, or a literal `%`, fall back to `local/<dir>`) |
| Issue 2, typed config keys | `18653f6` | R55 |
| Issue 3, recall for repos named Units | `18653f6`, `89fae37` | R56 |
| Issue 4, invalid kits and the bad-YAML crash | `8be74f4` | R59 |
| Issue 5, `.git` paths and foreign docs (5a, 5b), plus symlinked docs | `18653f6`, `305d4ce` | R57, R69 |
| Issue 6, merge request shorthand | `86bb98b`, `df91c9e`, `76ee45e` | R60, R72, R74 |
| EI1/EI2 table rows | `18653f6` | R58 (which rows were fixed, accepted or deferred) |
| EI5, spec paragraph | `ef362c6` and later | R66 |
| EI6, build report after `vcs commit` | `777c922`, `e8fc27a` | R61 |
| Q1, `unit depend` waits on unfinished work | `01734d8` | R62 |
| Q2, an agent approving its own token | Task 17 (pre-unit hook asks on any call that carries a token) | R65 |
| Batch noise from `multiple_claims` | `4b4a1aa` | R63 |
| Released inspect and screen units | `d74b58b` | R64, R70 |
| Phase 2 closing review (events at any depth, test types, ssh user, other-repo PRs) | `09e1ace`..`76ee45e` | R72-R74 |

Verified at `a6b0b1a` from a clean clone (1,178 tests, dist fresh), plus a two-person MCP run (9/9). `76ee45e` has 1,231 tests.

Still open: EI4 (Jake's call, out of scope per R66). Also, check any store built from a credentialed remote, and rotate that credential if it leaked (none exists on this machine).
The detailed sections below are the original investigation, kept for reference.

- Plan: `docs/superpowers/plans/2026-12-14-team-collaboration.md`
- Spec: `docs/superpowers/specs/2026-12-14-team-collaboration-design.md`
- Ledger: `.superpowers/sdd/2026-12-14-team-collaboration/progress.md` (git-ignored, so only on this machine). It holds every ruling (R1-R52) and deferred minor.

## In progress

### [x] EH1. Finish phase 2: review and fix Task 13, commit, summarize

*Updated Dec 15, 2026, at `f18869e`.* The code is committed, no agents are running, and phase 2 is waiting for Jake's review. Phase 3 hasn't started.

Task 13 is claims and claim enforcement (`2b4bcd2`). Its fixes:

| Round | Commits | Independent review |
|---|---|---|
| 1 | `bcd3a27`, `fd07284`, `ed48b60`, `31a3f78` | Re-reviewed. What was left open went to round 2. |
| 2 | `186b58b`, `de0da7b` | Re-reviewed. What was left open went to round 3. |
| 3 | `c06dec7` (cleanup retry, store cleanup, PR number in `inspect`) | None |
| 3, follow-up | `f18869e` (recreated branches, PR number in `unit start`) | None. It introduced [issue 6](#6-gitlab-merge-request-shorthand-gets-the-wrong-unit). |

Jake skipped the remaining reviews to do them himself. The review of `de0da7b..35d8930` was stopped partway, so its findings aren't a complete list.

Done:

- [x] Land fix round 3 and its follow-up.
- [x] Give Jake the summary of changes in functionality and files, covering `eabb7ed..f18869e`.
- [x] Stop before Task 14 (phase 3).

Jake's review:

- [ ] Review `git diff eabb7ed..f18869e -- . ':(exclude)dist'`. These commits had no completed independent review:
  - `41686d5` and `1bd5aa2`: URL and case fixes. Claude resolved their merge conflict and changed three test expectations.
  - `b02e5d5`, `b6be5a0` and `35d8930`: dead-code removal, written by Claude.
  - `c06dec7` and `f18869e`: fix round 3. Start with `src/store/log.ts` (cleanup deletes files) and `src/tools/vcs.ts` (retry markers).
- [ ] Decide which [investigation items](#to-investigate) to fix before closing phase 2. Issue 1 and 5b should come before any push or shared store.
- [ ] Answer the open questions below.

After the review:

- [ ] Make the fixes Jake picks.
- [ ] From a clean clone, run `npm run typecheck && npm run build && npm test && npm run check:dist`. The last clean-clone run was `de0da7b` (830 tests). At `f18869e` the fix agent's log shows 1,007 passing with a 120-second timeout, which hasn't been rerun. Under load some tests hit the default 20 seconds: use `npx vitest run --testTimeout=120000 --hookTimeout=120000`.
- [ ] Drive the built MCP server as two people: claim, warning, takeover, owner-only answer, release. The last such run was on the `b6be5a0` code (34 of 34 checks passed).
- [ ] Check off Task 13 steps 1-5 in the plan and commit.
- [ ] Get Jake's go-ahead before starting Task 14 (phase 3).

Open questions for Jake:

- `unit start` claims before dependencies and files are known, so those two warnings rarely fire for a unit's creator (Q1). Recommended: make `unit depend` wait for confirmation on unfinished dependencies.
- An agent can get an acknowledge token from `unit check` and approve itself until the phase 4 hook exists (Q2).
- Batch asks for confirmation on every start after the first (`multiple_claims`). Recommended: make your own other claims informational.
- Released inspect and screen units show as "ready" forever. Recommended: count them as done.
- Any of the rulings from this run to overturn (R37-R53, each in the ledger with its cost if wrong).
- Which deferred minors to fix before phase 3. Recommended at least: git's background maintenance racing a rebase (Task 14), and the loser of a create race overwriting the winner's `source.md` (Task 15).

### [x] EI1. Fix Azure DevOps and sourcehut namespace URLs

*Corrected Dec 15, 2026, by testing each claim at `f18869e` against `de0da7b`.* Committed in `41686d5` (ruling R50). The reported bug is fixed, but the commit caused or widened other bugs, so this stays open. Its independent review was stopped partway at Jake's request and gave no verdict.

What works:

- Azure DevOps and sourcehut repos can start units with source text.
- The standard Azure cloud forms give one namespace: HTTPS, `v3` SSH, `visualstudio.com`, `DefaultCollection` and the short form with no project.
- sourcehut HTTPS and SSH give one namespace.
- Unsafe URL segments become a readable slug plus a short hash. The store's doc path rule is unchanged.

What doesn't:

| Problem | Introduced | Tracked |
|---|---|---|
| Credentials in some URL shapes reach committed paths | Older, widened by `41686d5` | [Issue 1](#1-secrets-in-remote-urls-reach-store-paths) |
| Older or hand-typed `repos:` keys stop matching | `41686d5` for Azure and `%20` keys | [Issue 2](#2-config-keys-are-silently-ignored) |
| `serve.git?repo=a` and `serve.git?repo=b` share a namespace, so two repos share units and claims | `41686d5` | Here |
| A repo really named like a rewritten segment (`my-project-dff9bd`) shares that repo's namespace | `41686d5` | Here |
| Over SSH, repos named `a%20b` and `a b` share a namespace | `41686d5`, as R50 specified | Here |
| `alice@host:~/repos/web` and `bob@host:~/repos/web` share a namespace | Older | Here |
| Azure `_full`, `_optimized` and legacy `_ssh` URLs get their own namespaces | Older | Here |
| `test/tools/remote-namespace.test.ts:40` has a type error (tests aren't typechecked by the build) | `41686d5` | Here |

Accepted behavior change: a URL where a credential or query can't be told apart from the path, such as `https://host/o/r?token=x`, becomes `local/<dir>`, so teammates on that remote don't share units.

The paragraph proposed in EI5 overstates this fix: "credentials and queries never enter a namespace" is false until issue 1 is fixed, and "every clone URL" is false for the three Azure forms above.

Left to do:

- [x] Fix issue 1, and the part of issue 2 this commit caused.
- [x] Fix or explicitly accept each row tracked here.
- [ ] Jake reviews `41686d5` and those fixes, then close this.

### [x] EI2. Fix namespaces that differ only in URL letter case

*Corrected Dec 15, 2026, by testing each claim at `f18869e` against `de0da7b`.* Committed in `1bd5aa2` (ruling R51). The reported bug is fixed, but the commit broke recall for some repos, so this stays open. Its independent review was stopped partway at Jake's request and gave no verdict.

What works:

- Clones whose URLs differ only in case, including the host and a `.GIT` suffix, share one lowercase namespace, with its units and claim warnings.
- A typed `repos:` key or `repo` input matches in any case, but only if it is otherwise spelled exactly like the derived namespace.

What doesn't:

| Problem | Introduced | Tracked |
|---|---|---|
| Recall finds nothing for a repo, owner, group or project named `Units` | `1bd5aa2` | [Issue 3](#3-case-fix-breaks-recall-for-repos-named-units) |
| Typed namespaces are only lowercased, so other spellings of the same repo don't match | Gap in `1bd5aa2`, exposed by `41686d5` | [Issue 2](#2-config-keys-are-silently-ignored) |
| In team mode with no origin, `doctor` proposes `local/<dir>` while the tools use `local/<hash>/<dir>`, so the proposed key never matches | Older, deferred to Task 23 | Here |
| An email differing only in case gives one person a second team-mode local namespace | Older | Here |

Accepted behavior changes:

- On a case-sensitive host, two repos differing only in case share a namespace.
- Two `repos:` keys in one layer that differ only in case are a config error for that layer.
- `doctor` and briefs show an invalid kit's real error. `system kits` still calls it missing ([issue 4](#4-system-kits-reports-an-invalid-kit-as-missing)).

Left to do:

- [x] Fix issue 3, and issue 2 together with EI1.
- [x] Fix, defer or explicitly accept each row tracked here.
- [ ] Jake reviews `1bd5aa2` and those fixes, then close this.

## To investigate

Added Dec 15, 2026. Issues 1-5 come from the stopped review of `de0da7b..35d8930`, and issue 6 from reading the `f18869e` diff. Each issue was reproduced on `f18869e`, and compared with `de0da7b` (before the URL and case fixes) and `b20daf8` (end of phase 1). Line numbers are as of `f18869e`. Causes and fix directions come from reading the code: no fix has been written or tested in the code.

| Issue | Priority | Introduced |
|---|---|---|
| [1. Secrets in remote URLs reach store paths](#1-secrets-in-remote-urls-reach-store-paths) | Important: fix before any push, merge or shared store | Older, made worse by `41686d5` |
| [2. Config keys are silently ignored](#2-config-keys-are-silently-ignored) | Important | `41686d5`, and `1bd5aa2` didn't cover it |
| [3. Case fix breaks recall for repos named Units](#3-case-fix-breaks-recall-for-repos-named-units) | Important | `1bd5aa2` |
| [4. System kits reports an invalid kit as missing](#4-system-kits-reports-an-invalid-kit-as-missing) | Minor, but see 4b | Older |
| [5. Ledger creates folders in the store .git](#5-ledger-creates-folders-in-the-store-git) | Minor, but see 5b | Older |
| [6. GitLab merge request shorthand gets the wrong unit](#6-gitlab-merge-request-shorthand-gets-the-wrong-unit) | Important | `f18869e` |

### Reproduction setup

Paste this once, in bash or zsh, from the repo root after `npm run build`. Every `probe` uses a fresh temp repo, store, home and config, so it never touches `~/.harness` or a real remote. All secrets below are fake.

```bash
probe() {
  local origin="$1" body="$2" t
  t=$(mktemp -d "${TMPDIR:-/tmp}/harness-probe.XXXXXX")
  mkdir "$t/repo" "$t/home"
  printf '[user]\n  name = Probe\n  email = probe@example.test\n' > "$t/gitconfig"
  git -C "$t/repo" init -q
  git -C "$t/repo" remote add origin "$origin"
  ( export GIT_CONFIG_GLOBAL="$t/gitconfig" HARNESS_HOME="$t/home" HARNESS_VAULT="$t/store" \
      HARNESS_LOCAL="$t/local" HARNESS_CACHE="$t/cache" HARNESS_CONFIG="$t/config.yaml" T="$t" H="$PWD"
    node --input-type=module -e "
      import fs from 'node:fs';
      import { execFileSync, spawnSync } from 'node:child_process';
      const { T, H } = process.env;
      const { makeContext } = await import(H + '/dist/server.js');
      const { findTool } = await import(H + '/dist/registry/index.js');
      const { dispatch } = await import(H + '/dist/registry/tools.js');
      const call = async (tool, args) => {
        const r = await dispatch(findTool(tool), args, makeContext(T + '/repo'));
        console.log(tool, args.action, r.envelope.ok ? 'ok:' : 'FAILED:', r.envelope.summary);
        return r;
      };
      const storeFiles = () => execFileSync('git', ['-C', T + '/store', 'ls-files'], { encoding: 'utf8' });
      $body" )
}
```

### 1. Secrets in remote URLs reach store paths

- [x] Investigate and fix.

**Problem.** The repo namespace is built from the `origin` URL, then used as a committed folder path and as `repo` in every event. With some URL shapes, the credential becomes part of that namespace. In a shared store every teammate gets it, and deleting the file later doesn't remove it from git history.

**Reproduce.**

```bash
for origin in 'https://tok/en-fakesecret9@host.test/o/r' \
  'ext::sh -c helper --token=fakesecret9 https://host.test/o/r' \
  'https://proxy.test/https:%2F%2Fuser:fakesecret9%40mirror/o/r'; do
  probe "$origin" "await call('unit', { action: 'start', source: 'ticket', ref: 'SEC-1', text: 'x' });
    console.log('secret committed:', storeFiles().includes('fakesecret9'));"
done
```

- **Now:** all three start, and print `secret committed: true`.
- **Expected:** `secret committed: false`.
- **History:** at both older commits these leaked only when started without `text`. With `text` they failed on the doc path rule. `41686d5` makes those paths valid, so both cases now commit. The secret is lowercased and slugged, which doesn't make it safe.

**Cause.** In `src/store/remote.ts`, `parseRemote` (15-32) looks for credentials on the raw string, and each shape gets past it differently:

| Shape | Why it gets through |
|---|---|
| `tok/en…@host` (unencoded slash in the credential) | `URL_FORM` (7) ends the host at the first `/`, so the host is `tok` and the rest is path. The check at line 30 needs a `:` before the `@`, and there is none. |
| `ext::…` (git remote helper) | `SCP_FORM` (5) accepts it as host `ext`. A helper's argument can be a whole command line. |
| nested URL with `%40` | The check runs before `percentDecode` (81), so it never sees the `@`. |

Nothing catches it later: `commitStream` in `src/store/unit-store.ts` screens event data and docs, but not `ns`, `repo` or paths.

**Where to look.**

- `src/store/remote.ts`, and `repoNamespace` in `src/store/paths.ts:55-71`.
- `commitStream` in `src/store/unit-store.ts`, for a second line of defense.
- Other places the namespace lands: `~/.harness/local/`, the digest cache, briefs and tool output.
- `src/system/doctor.ts:66,81` prints the store's own remote URL with any credentials in it (by reading, not reproduced).

**Fix direction.**

- Prefer an allowlist: known schemes (`https`, `http`, `ssh`, `git`) and strict scp form. Anything else becomes `local/<dir>`, as unparseable remotes already do.
- Run the credential checks on the decoded value as well as the raw one.
- Screen the namespace before the first write.
- Keep the legitimate `@` cases passing (`keeps an @ that cannot end a credential` in `test/store/remote.test.ts`): `/@ada/web` and `o/app@2`.

**Decide.** Is falling back to `local/<dir>` acceptable for unusual remotes? Those teammates won't share units.

**Done when.**

- [ ] The three shapes are regression tests that search committed paths, event contents and tool output for the secret, with and without `text`.
- [ ] The Azure, sourcehut and GitHub cases in `test/store/remote.test.ts` still pass.
- [ ] Any store created by a build of this branch from a credentialed remote is checked. If one leaked, rotate that credential.

### 2. Config keys are silently ignored

- [x] Investigate and fix.

**Problem.** Derived namespaces are decoded, made store-safe and lowercased. Namespaces a person types are only lowercased, so the two no longer match. Configured commands, base branch and capabilities are dropped, and `doctor` reports healthy. Gates and `exec` then use inferred values.

**Reproduce.**

```bash
probe 'https://dev.azure.com/org/project/_git/repo' "
  fs.writeFileSync(process.env.HARNESS_CONFIG, 'repos:\n  dev.azure.com/org/project/_git/repo:\n    commands:\n      check: echo CONFIGURED\n');
  await call('unit', { action: 'start', source: 'ticket', ref: 'CFG-1' });
  const r = await call('exec', { action: 'commands', id: 'CFG-1' });
  console.log('configured command used:', r.text.includes('CONFIGURED'));
  await call('system', { action: 'doctor' });"

probe 'https://example.test/My%20Project/web' "
  await call('ledger', { action: 'add', repo: 'example.test/My Project/web', kind: 'ask', text: 'x' });
  await call('ledger', { action: 'list' });"
```

- **Now:** the first prints `configured command used: false` and `doctor ok: healthy`. The second adds an entry, then lists 0.
- **Expected:** `true`, and 1 entry.
- **History:** the Azure key worked at both older commits, so it's a regression. The ledger case with a typed space was already broken.

| Typed key | Namespace now derived | Worked at `de0da7b` |
|---|---|---|
| `dev.azure.com/org/project/_git/repo` | `dev.azure.com/org/project/repo` | Yes |
| `dev.azure.com/org/My%20P/_git/repo` | `dev.azure.com/org/my-p-dbff84/repo` | Yes |
| `example.test/My%20Project/web` | `example.test/my-project-dff9bd/web` | Yes |
| `example.test/My Project/web` | `example.test/my-project-dff9bd/web` | No |
| `github.com/Acme/Web` | `github.com/acme/web` | Yes, and still works |

**Cause.** `repoNamespace` (`src/store/paths.ts:70`) runs `namespaceSegments` and then `canonicalNamespace`. Typed values go through `canonicalNamespace` (79) alone, which is just `toLowerCase()`.

**Where to look.**

- `src/config/validate.ts:60-79`: `repos:` keys and `tickets[].repo`, for every layer including kits.
- `src/tools/ledger.ts:10` and `src/tools/recall.ts:19`: the typed `repo` inputs.
- `proposeRepoConfig` in `src/system/doctor.ts:30`: the key it proposes must round-trip.

**Fix direction.**

- Make `canonicalNamespace` run the same segment rules as a derived namespace (split on `/`, `namespaceSegments`, then lowercase), so every caller gets it.
- It must be idempotent: a key that is already canonical, and any `local/...` key, stays unchanged.
- The existing duplicate-key error should then also catch two spellings of one repo in one layer. Reword its "differ only in letter case" message.
- A typed value that can't be made canonical should be an error, not an orphan namespace.

**Decide.** Accept old spellings silently, or accept them with a deprecation note in `doctor`? Recommended: accept with a note.

**Done when.**

- [ ] Every row of the table resolves to the derived namespace for config, ledger and recall.
- [ ] A test shows `canonical(derived) === derived` for every remote in `test/store/remote.test.ts`.
- [ ] A key that can't be used shows up in `doctor`.

### 3. Case fix breaks recall for repos named Units

- [x] Investigate and fix.

**Problem.** `recall search`, and the "Prior decisions" section of briefs that uses the same index, find no digests for a repo, owner, group or Azure project named `Units`. The digests are stored correctly. Only the index misses them.

**Reproduce.**

```bash
for origin in https://github.com/acme/Units.git https://github.com/Units/web.git \
  https://dev.azure.com/org/Units/_git/web https://github.com/acme/web.git; do
  probe "$origin" "await call('unit', { action: 'start', source: 'ticket', ref: 'REC-1' });
    await call('digest', { action: 'write', id: 'REC-1', summary: 'zebra migration', decisions: [] });
    await call('recall', { action: 'search', query: 'zebra' });"
done
```

- **Now:** 0 hits for the first three, 1 for the last (the control).
- **Expected:** 1 hit for all four.
- **History:** the first three found their digest at both older commits. An already lowercase `units` was broken there too.

**Cause.** `findDigests` in `src/store/index.ts` walks the store and treats the first folder named `units` as a namespace's unit container, without descending further. Since `1bd5aa2`, `Units` is stored as `units`, so the walk stops one level too early.

**Where to look.**

- `findDigests` and its `walk`, plus `readIndex` and `readCache`, in `src/store/index.ts`.
- Other code that finds `units` or `ledger` by name instead of starting from a known namespace. A repo named `Ledger` works today.

**Fix direction.**

- Recognize a unit by its whole shape (`units/<id>/docs/digest.md`) and keep descending otherwise. Or take the paths from `git ls-files` and match from the right.
- Don't rename or escape the namespace: that would move existing units.
- **Cache trap:** `readIndex` reuses its cache while the store's HEAD is unchanged, and `readCache` doesn't check the schema version. An empty index built by the bug survives the fix until the next store commit or `recall reindex`. Version the cache.

**Done when.**

- [ ] All four cases and lowercase `units` find their digest, with the right `repo` on each hit.
- [ ] `units` as owner and repo at once (`units/units`) works.
- [ ] A cache built before the fix gets rebuilt.

### 4. System kits reports an invalid kit as missing

- [x] Fix the message (4a).
- [x] Fix the crash (4b).

**4a. Problem.** A kit that exists and fails validation is listed as "Missing … (not found on the kit search path)", which sends you looking for a path problem. `doctor` shows the real error.

**Reproduce.**

```bash
probe https://github.com/acme/web.git "
  fs.mkdirSync(T + '/home/.harness/kits/broken', { recursive: true });
  fs.writeFileSync(T + '/home/.harness/kits/broken/kit.yaml', 'bogus_key: 1\n');
  fs.writeFileSync(process.env.HARNESS_CONFIG, 'kits: [broken, absent]\n');
  console.log((await call('system', { action: 'kits' })).text.split('\n').slice(0, 2).join(' / '));"
```

- **Now:** `Missing: broken, absent`.
- **Expected:** `absent` is missing, and `broken` is invalid, with file, line and reason.

**Cause.** `src/tools/system.ts:38-43` computes "missing" as wanted minus loaded. `discoverKitsDetailed` (`src/kits/discover.ts`) already separates `errors` from `missing`, but `LoadedConfig` (`src/config/load.ts`) flattens both into `errors`.

**Fix direction.** Carry the two lists, with the kit name on each error, through `LoadedConfig`. Show `Invalid:` apart from `Missing:` in both the text and the envelope.

**4b. Found while reproducing, more serious: bad YAML in a kit's `rules.yaml` stops the MCP server from starting.**

```bash
probe https://github.com/acme/web.git "
  fs.mkdirSync(T + '/home/.harness/kits/broken', { recursive: true });
  fs.writeFileSync(T + '/home/.harness/kits/broken/kit.yaml', 'kits: []\n');
  fs.writeFileSync(T + '/home/.harness/kits/broken/rules.yaml', 'a: [\n');
  fs.writeFileSync(process.env.HARNESS_CONFIG, 'kits: [broken]\n');
  const r = spawnSync(process.execPath, [H + '/dist/server.js'], { cwd: T + '/repo', input: '', encoding: 'utf8' });
  console.log('server exit', r.status, r.stderr.split('\n')[0]);"
```

- **Now:** `server exit 1 harness server failed: YAMLParseError`.
- **Expected:** exit 0, with the error reported as a skipped kit.
- **Cause:** `loadKit` (`src/kits/manifest.ts`) calls `parseYaml` on `rules.yaml` unguarded, although `loadConfig` promises never to throw. `kit.yaml` is handled properly with `parseYamlDocument` and `documentError`: do the same.
- **Also affects hooks:** they load the same config. A push to main is still blocked (tested), but with a stack trace. By reading `hooks/guard.mjs:56-65`, commands outside its short dangerous list run with only a warning, so the other guards are off.

**Done when.**

- [ ] Tests cover an absent kit, an invalid `kit.yaml` and malformed YAML in each of the two files.
- [ ] The server starts in all of those cases.

### 5. Ledger creates folders in the store .git

- [x] Fix the write path (5a).
- [x] Fix the read path (5b).

**5a. Problem.** `ledger add` accepts `.git`, `.git/hooks`, `.GIT` or `x/.git` as `repo`. It writes event files there, fails when git refuses the pathspec, deletes the files and leaves the folders behind.

**Reproduce.**

```bash
probe https://github.com/acme/web.git "
  await call('unit', { action: 'start', source: 'ticket', ref: 'LED-1' });
  await call('ledger', { action: 'add', repo: '.git/hooks', kind: 'ask', text: 'x' });
  console.log('folder left in .git:', fs.existsSync(T + '/store/.git/hooks/ledger'));"
```

- **Now:** a raw pathspec error, then `folder left in .git: true`.
- **Expected:** refused before any write, then `false`.

**Cause.** `isSafeNamespace` (`src/store/local.ts:26-29`) rejects only empty, `.` and `..` segments, backslash and NUL. `repoOf` (`src/tools/ledger.ts:9-11`) passes typed input straight on, and `commitBatch` (`src/store/log.ts:96-99`) creates folders before git has a say.

**Fix direction.**

- Give `isSafeNamespace` the rule derived namespaces already meet: each segment matches `^(?!\.)[A-Za-z0-9._-]+$`. Settle issue 2 first or together, so a typed `My Project` is canonicalized before this check refuses it.
- Keep the check at the store boundary (`recordLedger`, `commitStream`), not only in the tool.
- Check whether a typed `repo` should also be barred from reaching inside another namespace's `units/` or `ledger/` tree (not tested).

**5b. Found while reproducing, more serious: a teammate's event can read the store's `.git/config` into a brief.** It has the same root cause (`.git` is a valid store path), on the read side. It needs a crafted event, which phase 3 sync would deliver from other machines.

```bash
probe https://github.com/acme/web.git "
  await call('unit', { action: 'start', source: 'ticket', ref: 'DOC-1', text: 'mine' });
  execFileSync('git', ['-C', T + '/store', 'remote', 'add', 'origin', 'https://user:fakesecret9@host.test/team.git']);
  const { withWriteLock } = await import(H + '/dist/store/log.js');
  const { newEventId } = await import(H + '/dist/store/events.js');
  const at = new Date(Date.now() + 1000), actor = { email: 'mate@example.test', name: 'Mate', agent: 'm', machine: 'm' };
  withWriteLock(T + '/store', (append) => append([{ schema: 1, id: newEventId(at, actor), repo: 'github.com/acme/web', unit: 'DOC-1',
    type: 'doc.written', at: at.toISOString(), actor, data: { name: 'source.md', file: '.git/config' } }]));
  const r = await call('unit', { action: 'brief', id: 'DOC-1', stage: 'define' });
  console.log('store credential in brief:', r.text.includes('fakesecret9'));"
```

- **Now:** `store credential in brief: true`.
- **Expected:** `false`, with the event skipped and reported.
- **Cause:** the `doc.written` schema (`src/store/events.ts`) accepts `.git/config`, and `materialize` and `readSharedDoc` (`src/store/workdir.ts`) check only that the file is inside the store.
- **Fix direction:** accept a doc file only under its own event's `<repo>/units/<unit>/docs/<name>/`. Enforce it in replay and again in both readers.

**Done when.**

- [ ] `.git` in any case and at any depth is refused with nothing created.
- [ ] A normal ledger add still works.
- [ ] A `doc.written` pointing into `.git`, or at another unit's docs, is skipped and reported.

### 6. GitLab merge request shorthand gets the wrong unit

- [x] Investigate and fix.

Found by reading the `f18869e` diff, then reproduced and compared with `c06dec7`, the commit before it.

**Problem.** `unit start` with source `pr` no longer finds the number in `!7`, GitLab's usual way to name a merge request. The id becomes `local-<hash>` of the pasted text, or of the ref when there is no text, which has two effects:

- **One merge request becomes two units.** One person starts `!7`, another starts its URL, and both hold a claim with no warning.
- **Two merge requests become one unit.** `!7` and `!8` started with the same text ("Bump dependencies") get the same id. The second start reports success as "already exists", and that work goes onto the first one's unit.

**Reproduce** (after the [setup](#reproduction-setup)).

```bash
probe https://gitlab.com/acme/web.git "
  const first = await call('unit', { action: 'start', source: 'pr', ref: '!7' });
  process.env.HARNESS_IDENTITY = 'second@example.test';
  const second = await call('unit', { action: 'start', source: 'pr', ref: 'https://gitlab.com/acme/web/-/merge_requests/7' });
  console.log('same merge request:', first.envelope.data.id, second.envelope.data.id);"

probe https://gitlab.com/acme/web.git "
  const a = await call('unit', { action: 'start', source: 'pr', ref: '!7', text: 'Bump dependencies' });
  const b = await call('unit', { action: 'start', source: 'pr', ref: '!8', text: 'Bump dependencies' });
  console.log('different merge requests:', a.envelope.data.id, b.envelope.data.id);"
```

- **Now:** `same merge request: local-3562ac28 pr-7`, both starts ok. Then `different merge requests: local-70ec1923 local-70ec1923`, the second saying "already exists".
- **Expected:** `pr-7` for both starts in the first case, with the second person getting `needs_confirmation`. In the second case `pr-7` for the first start, and `pr-8` for the second (which asks about holding several claims first).
- **History:** both cases behaved as expected at `c06dec7`.

**Refs that changed in `f18869e`.**

| Ref | `c06dec7` | `f18869e` | Should be |
|---|---|---|---|
| `!7`, `group/project!7`, `group/sub/project!7` | `pr-7` | `local-…` | `pr-7` |
| `MR !7`, `mr 7`, `PR !7` | `pr-7` | `local-…` | `pr-7` |
| `pull/7`, `merge_requests/7` (no leading slash) | `pr-7` | `local-…` | `pr-7` |
| `group/sub/project#7` | `pr-7` | `local-…` | Decide: on GitLab `#` means an issue |
| sourcehut `…/patches/12`, Gerrit `…/+/123` | `pr-12`, `pr-123` | `local-…` | Decide: support these hosts or not |
| `…/-/issues/3` | `pr-3` | `local-…` | `local-…` (intended) |
| `…/merge_requests/7#note_987654` | `pr-987654` | `pr-7` | `pr-7` (what the commit fixed) |

**Cause.** `f18869e` replaced "the trailing digits of the ref" in `startUnitId` with the strict `pullNumber` (both in `src/store/ids.ts`):

- `PULL_SHORT` knows `7`, `#7`, `PR #7` and `owner/repo#7`, but neither `!` nor `MR`.
- `PULL_PATH` needs a `/` before `pull` or `merge_requests`.
- With no number, `startUnitId` hashes `text` before `ref`, which is what merges two merge requests.

`inspect` uses the same parser, so its brief prints a literal `inspect-pr-<number>` for `!7`. It already did at `de0da7b`, and the same fix covers it.

**Fix direction.** These two patterns were tried standalone against the first three rows and the URL cases in the existing tests, and not in the code:

```js
const PULL_SHORT = /^(?:(?:(?:pr|mr)[ -]?)?[#!]?|[\w.-]+\/[\w.-]+#|(?:[\w.-]+\/)+[\w.-]+!)(\d{1,20})$/i;
const PULL_PATH = /(?:^|\/)(?:pull|pulls|pull-requests|pullrequest|merge_requests)\/(\d{1,20})(?:\/|$)/i;
```

They don't remove the merge for refs that still have no number. For source `pr`, derive the synthetic id from the ref whenever there is one, and from the text only without a ref. That changes a test in `test/store/ids.test.ts` that pins text first (`has no number in its path, so it gets a synthetic id`).

**Decide.** Units started from `!7` by a build at `f18869e` keep their `local-…` id after the fix. Recommended: no migration, since the branch was never pushed.

**Done when.**

- [ ] Every "should be" row is a test for both `startUnitId` and the inspect brief.
- [ ] Two people starting one merge request by shorthand and by URL get the claim warning.
- [ ] Two different refs with the same text never share an id.
- [ ] The fragment, query and `/files` cases fixed by `f18869e` still pass.

## Done

### [x] EI3. Remove the dead vault helpers

Done in `b02e5d5`, which also closed Task 4 step 3 in the plan. The wider dead-code sweep that followed is `b6be5a0` and `35d8930`.

## Decisions for Jake

### [ ] EI4. Decide: remove or wire up seven config keys nothing reads

`src/config/schema.ts` accepts these keys, and no code or brief reads them. All predate this branch.

| Key | Note | Recommendation |
|---|---|---|
| `roles.counterweight` | | Deprecate |
| `repos.<ns>.subprojects` | | Deprecate |
| `repos.<ns>.constraints.test_flags` | | Deprecate |
| `repos.<ns>.constraints.package_manager` | `doctor` proposes it | Deprecate, and stop proposing it |
| `tickets[].repo` | | Deprecate |
| `tickets[].subproject` | | Deprecate |
| `tickets[].url` | Its reader, `ticketUrl` in `src/config/tickets.ts`, has no caller | Wire into the brief |

The schema is strict, so deleting a key outright makes any config file that sets it fail that whole layer. Deprecate through `src/config/legacy.ts`.

### [x] EI5. Decide: add the namespace paragraph to the approved spec

The URL-fix agent wrote this for §7.2, directly before the **Replay** paragraph. It was held out of `41686d5` because the spec is already approved.

> A namespace from a remote has only store-safe segments (`src/store/remote.ts`, R50). A URL
> segment is percent-decoded once; if it still has characters outside `A-Za-z0-9._-` or starts
> with a dot, it becomes `<slug>-<6 hex of sha256 of the lowercased value>`. Every clone URL of
> one dev.azure.com or visualstudio.com repo gives `dev.azure.com/<org>/<project>/<repo>`.
> Credentials and queries never enter a namespace: a URL where they can't be told apart from
> the path (a `:` with a later `@` outside the userinfo, or a query not after `.git`) is
> treated like a repo with no remote.

Recommendation: add it, plus one sentence saying namespaces are lowercase (R51). The same text is a patch at `.superpowers/sdd/2026-12-14-team-collaboration/spec-namespace-paragraph.patch`.

### [x] EI6. Decide: fix the build subagent's report that fails after `vcs commit`

`vcs commit` moves the unit from build to review, so the build subagent's closing `unit report` for build is refused ("is at review, not build"). Every conductor run hits this. It predates phase 2 (reproduced at `b20daf8`) and doesn't block phase 3.

Recommendation: accept a build report while the unit is at review if a commit was recorded this cycle and no review report exists yet, without affecting routing.

Files: `src/tools/unit.ts` (report), `src/tools/vcs.ts` (commit), `skills/build/SKILL.md`, `src/flows/conductor.ts`.
