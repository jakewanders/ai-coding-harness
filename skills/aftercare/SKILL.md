---
name: aftercare
description: "Triage follow-up comments on a shipped unit into fix now, new ticket, or reply only, with drafted text for each."
flow: aftercare
argument-hint: "<source> [id] [mode]"
---

# aftercare

Follow @root/skills/_shared/standing-rules.md and @root/skills/_shared/style.md.

## First action

Claim the unit (a finished one has no holder), pull the follow-up comments into its PR threads, then
request the aftercare brief; it buckets them and drafts text at `drafts/aftercare.md`.

```harness
unit claim { "id": "<id>" }
pullreq threads { "id": "<id>", "threads": [] }
unit brief { "id": "<id>", "stage": "aftercare" }
```

## Procedure

1. Re-check the heuristic buckets: a defect the change introduced is fix now; anything beyond the shipped criteria is a new ticket; questions are reply only.
2. Fix now: start a follow-up unit from the PR with an explicit id (`<n>` is the follow-up's number) and run it through the conductor; do not patch the shipped branch ad hoc. Start it after step 5, so it doesn't ask about a second claim; the calls below are in that order, with the follow-up's `unit start` last.
3. New ticket: draft it by hand under `drafts/`, file it only after approval, and link it in the reply.
4. Post replies only with the user's approval.
5. Report, then release the unit if you claimed it for this flow. If you reported blocked with questions, keep the claim until the user has answered, then report again and release.

```harness
ledger add { "kind": "ask", "text": "<standing ask from a comment>", "id": "<id>" }
unit report { "id": "<id>", "stage": "aftercare", "outcome": "done", "summary": "<buckets and actions>" }
unit release { "id": "<id>" }
unit start { "source": "pr", "ref": "<pr url>", "id": "<id>-fix-<n>" }
```

## Done when

Every open comment sits in a bucket with drafted text and the user has seen the plan.
