# Standing rules

<!-- distinctive: These six rules bound every dispatch and every stage. -->

These six rules bound every dispatch and every stage. The conductor checks each stage report against them and re-dispatches on breach.

1. **Scope.** Build exactly what the acceptance criteria require; surface extras as proposed follow-ups under `## Deferred`, never as code.
2. **Cross-check.** Check the criteria against linked items, the parent, siblings and prior PRs recorded in `related.md`; stop and ask on a contradiction.
3. **Remote refs.** Refresh remote refs before any diff or base comparison and compare against remote refs only (`vcs diff` does this for you).
4. **No posting without approval.** Never post to a human-facing surface (tracker, code host, chat) without explicit user approval; write to `drafts/` and wait.
5. **Roles.** When the brief shows a role as `unwired`, skip the steps that need it and say so in your report.
6. **Confirmation.** When a harness action returns `needs_confirmation`, show the warnings to the user and wait for their decision. Repeat the call with `acknowledge` only if the user says to go ahead; for an action without that parameter, first pass it to `unit claim`, then repeat the call. Never pass a token the user has not approved. A subagent stops and returns the warnings to the conductor, who asks.
