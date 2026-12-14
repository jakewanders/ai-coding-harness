# Shared work state and journal board: plan index

**Spec:** [`docs/superpowers/specs/2026-12-14-shared-board-design.md`](../specs/2026-12-14-shared-board-design.md) (approved 2026-12-14).
Visual reference: [`2026-12-14-shared-board-journal-look.html`](../specs/2026-12-14-shared-board-journal-look.html).

The work is eleven plans. Each is one session (my estimate: 45 to 90 minutes of agent time, well inside
three hours), ends green, and is its own PR. Run them in order, except where the table allows parallel work.

| Plan | File | Needs |
|---|---|---|
| 1. Vault sync module | `2026-12-14-shared-board-01-vault-sync.md` | none |
| 2. Wire sync into dispatch and setup | `…-02-wire-sync.md` | 1 |
| 3. Actor identity and claims | `…-03-actors-claims.md` | 2 |
| 4. Liveness and claim commands | `…-04-liveness.md` | 3 |
| 5. Takeover and resume | `…-05-takeover-resume.md` | 4 |
| 6. Conflict-free shapes | `…-06-conflict-free.md` | 3 |
| 7. Status model | `…-07-status-model.md` | 4, 6 |
| 8. Board data | `…-08-board-data.md` | 7 |
| 9. Board renderer, project level | `…-09-render-project.md` | 8 |
| 10. Portfolio, unit panel, entry point | `…-10-render-portfolio-entry.md` | 9 |
| 11. Rollout | `…-11-rollout.md` | 5, 6, 10 |

Plans 5 and 6 can run in parallel once 4 is merged (6 only needs 3). Plan 7 follows 6, because it refreshes status after the inbox is folded. Plans 9 and 10 are frontend work: the executing
session invokes `frontend-design:frontend-design` first, as the user's standing instruction requires.

## How to run a plan

One fresh session per plan. Read the spec, this index and the plan. Use `superpowers:subagent-driven-development`
or `superpowers:executing-plans`. Start by checking that the previous plan's PR is merged and `npm test` passes.

## Shared contract

Every plan restates the signatures it uses in its own Interfaces blocks. This table is the one place to
check that they agree.

| Name | Defined in | Plan |
|---|---|---|
| `SyncResult`, `hasRemote`, `pullVault`, `commitPaths`, `pushVault`, `commitAndPush`, `cloneVault` | `src/sync/git.ts` | 1 |
| `formatCommitMessage`, `CommitEvent` | `src/sync/message.ts` | 1 |
| `ensureSharedIgnore` | `src/sync/share.ts` | 1 |
| `store` config keys and `StoreConfig` | `src/config/schema.ts`, `defaults.ts` | 1 |
| `Access`, `ActionDef.access` | `src/registry/tools.ts` | 2 |
| `syncedDispatch`, `COMMIT_TRIGGERS` | `src/sync/wrap.ts` | 2 |
| `connectVault` | `src/sync/connect.ts` | 2 |
| `Actor`, `resolveActor` | `src/actor/identity.ts` | 3 |
| `ClaimRecord`, `readClaim`, `writeClaim`, `claimUnit`, `publishClaim`, `ownershipError` | `src/store/claim.ts` | 3 |
| `readLocal`, `writeLocal`, `LocalRecord` | `src/store/local.ts` | 3 |
| `beforeAction`, `afterAction` | `src/registry/hooks.ts` | 3, 4 |
| `touchClaim`, `heartbeatDue`, `isStale` | `src/store/claim.ts` | 4 |
| `takeoverUnit`, `resumeUnit` | `src/store/takeover.ts` | 5 |
| `InboxEntry`, `writeInbox`, `readInbox`, `foldInbox` | `src/store/inbox.ts` | 6 |
| `ledgerDir`, `writeEntry`, `newLedgerId` | `src/store/ledger.ts` | 6 |
| `BaseStatus`, `StatusKind`, `StatusRecord`, `Thresholds`, `thresholdsFrom`, `computeStatus`, `applyClock` | `src/status/model.ts` | 7 |
| `readStatus`, `writeStatus` | `src/store/status.ts` | 7 |
| `ProjectMeta`, `readProject` | `src/store/project.ts` | 7 |
| `listAllUnits`, `BoardUnit`, `BoardProject`, `BoardModel`, `collectBoard` | `src/store/units.ts`, `src/board/collect.ts` | 8 |
| `formatDuration`, `statusLabel`, `renderPage`, `renderCard`, `renderProjectView` | `src/board/render/*` | 9 |
| `renderPortfolio`, `renderUnitPanel`, `renderBoard`, tool `board`, skill `board` | `src/board/render/*`, `src/tools/board.ts` | 10 |
| `adoptAll` and tool action `system adopt` | `src/sync/adopt.ts` | 11 |

## Settled values (from the spec, used by several plans)

Stale after 4 hours (`store.stale_after_hours`). Heartbeat commit at most once per 60 minutes
(`store.heartbeat_minutes`). Pull throttle 30 seconds (`store.pull_throttle_seconds`). Orange after 24 hours
waiting (`store.waiting_long_hours`). Red after 48 hours waiting (`store.attention_hours`). Pinned ticket text and
review findings are shared unless `store.share_source` is false.
