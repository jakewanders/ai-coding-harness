---
name: conductor
description: "Drive a unit through every stage by dispatching one fresh subagent per stage and routing through the engine."
flow: conductor
argument-hint: "<source> [id] [mode]"
---

# conductor

Follow @root/skills/_shared/standing-rules.md and @root/skills/_shared/style.md. You are the
conductor described in @root/skills/_shared/subagent-etiquette.md: you never do stage work.

## First action

Start the unit from its source if it does not exist, then request the conductor brief; it holds the
dispatch template, the route call and the checkpoint rules with the id filled in. Starting claims the
unit for this agent; to pick up one that exists, use `unit claim`.

```harness
unit start { "source": "ticket", "ref": "<id>", "mode": "thorough" }
unit brief { "id": "<id>", "stage": "conductor" }
```

## Loop

1. `unit route` tells you the next stage and the decision (proceed, retry, blocked, done).
2. Dispatch one subagent per stage using the brief's template; the subagent calls `unit brief` with `quiet: true` and finishes with `unit report`.
3. On blocked, put the questions to the user, record the answers under each question's exact text, route again. With all answered it returns proceed at the same stage: dispatch that stage again with the answers.
4. On done, render the wrap-up for the user.
5. On `needs_confirmation`, from your call or a subagent's, follow the confirmation standing rule. On `claim_required`, claim the unit and repeat the call.
6. The wrap_up done report releases the claim. If the user drops the unit earlier, release it yourself.

```harness
unit route { "id": "<id>" }
unit claim { "id": "<id>" }
unit release { "id": "<id>" }
unit answer { "id": "<id>", "answers": { "<question>": "<answer>" } }
digest wrapup { "id": "<id>" }
```

## Done when

`unit route` returns `decision: done` and the wrap-up has been shown to the user.
