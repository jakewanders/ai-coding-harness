---
name: inspect
description: "Side-effect-free review of any pull request: run the review columns read-only and report a verdict."
flow: inspect
argument-hint: "<source> [id] [mode]"
---

# inspect

Follow @root/skills/_shared/standing-rules.md, @root/skills/_shared/style.md and the severity
rubric in @root/skills/_shared/severity.md. This flow is read-only: no commits, no pushes, no posts.

## First action

Start a unit from the PR reference with the explicit id `inspect-pr-<number>`, then request the inspect brief.
Starting claims it. If that unit exists or is finished, use `unit claim` instead.

On a unit doing its own work (any other unit, including the one behind the PR), don't record or synthesize:
that would replace its review verdict. Inspect on `inspect-pr-<number>` instead.

```harness
unit start { "source": "pr", "ref": "<pr url or #number>", "id": "inspect-pr-<number>" }
unit brief { "id": "inspect-pr-<number>", "stage": "inspect" }
```

## Procedure

1. Read the diff and the PR description. Fetch through the codehost role, or `vcs diff` when the branch is checked out.
2. Record each review column as `review_column`; record nothing else.
3. Synthesize and report the verdict with the top findings. Never post to the PR from this flow.
4. Release the unit if you claimed it for this flow. If you reported blocked with questions, keep the claim until the user has answered, then report again and release.

```harness
vcs diff { "id": "inspect-pr-<number>" }
evidence record { "id": "inspect-pr-<number>", "kind": "review_column", "payload": { "column": "criteria_forward", "findings": [] } }
evidence synthesize { "id": "inspect-pr-<number>" }
unit report { "id": "inspect-pr-<number>", "stage": "inspect", "outcome": "done", "summary": "<verdict and top findings>" }
unit release { "id": "inspect-pr-<number>" }
```

## Done when

The verdict and findings have been shown to the user.
