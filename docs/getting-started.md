# Get started with harness

This guide takes you from installing harness to running one piece of work through every
stage. You install the plugin, create a small practice repository, and ask Claude Code to
add a function through the harness. Along the way you see a safety hook block a shortcut
and find where harness keeps its records.

Plan for about 30 minutes, most of it watching the agent work.

## Before you begin

Make sure you have the following:

- [Claude Code](https://docs.claude.com/en/docs/claude-code/overview), installed and signed
  in.
- Node.js 22 or later. To check, run `node --version`.
- Git 2.28 or later, with your name and email set. Harness records who did each piece of
  work and refuses to write without an email. To set them, run the following commands:

  ```sh
  git config --global user.name "Your Name"
  git config --global user.email you@example.com
  ```

## Install the plugin

1. In a terminal, add the marketplace and install the plugin:

   ```sh
   claude plugin marketplace add jakewanders/ai-coding-harness
   claude plugin install harness@ai-coding-harness
   ```

   The plugin ships with its compiled code, so there is no build step.

1. Start a new Claude Code session so that the plugin loads.
1. In the session, run `/mcp` and check that `plugin:harness:harness` shows as connected.

## Create a practice repository

Use a throwaway repository for your first run. The following commands create one with a
test command and no other code. Node's built-in test runner needs no dependencies.

```sh
mkdir harness-practice && cd harness-practice
git init -b main
npm init -y
npm pkg set scripts.test="node --test"
git add -A && git commit -m "chore: start"
```

Harness reads the `test` script from `package.json`, so you don't need any configuration
for this repository.

## How the pieces fit together

A *unit* is one piece of work that harness tracks from start to finish. Each unit moves
through six stages: define, build, review, walkthrough, pr and wrap_up.

- The **conductor** skill drives a unit through the stages. It sends each stage to a fresh
  subagent, asks the harness where to go next, and stops to ask you when a stage is
  blocked.
- Each **stage skill** tells the agent what to do in that stage. The harness MCP server
  (Model Context Protocol, the way Claude Code calls outside tools) records the agent's
  *evidence*, such as test runs and self-critiques.
- **Gates** check that evidence before a unit moves on, commits or pushes. A failing gate
  refuses and names the step that fixes it.
- **Hooks** watch every command the agent runs and block unsafe ones, inside a unit or not.
- The **store** keeps a record of every step, so a later session, or a teammate, can see
  what happened.

## Start your first unit

1. Open Claude Code in the `harness-practice` folder:

   ```sh
   claude
   ```

1. Start the conductor. Say where the work comes from (`text`), then describe it:

   ```text
   /harness:conductor text "Add a greet(name) function in greet.js that returns 'Hello, <name>!' and throws an error when name is empty. Add tests with node:test."
   ```

   Because the work comes from plain text and not from a ticket, harness gives the unit an
   id like `local-1a2b3c4d`. With a tracker connected, pass a ticket key instead, for
   example `/harness:conductor ticket ABC-123`.

1. Watch the stages run. The following table shows what happens in each one and when you
   need to act.

| Stage | What harness does | What you do |
|---|---|---|
| define | Saves your text word for word, writes the requirement, and numbers the acceptance criteria (`AC-1`, `AC-2`). | Answer if it asks about something unclear. |
| build | Creates a separate working copy (a git worktree) beside your repository, at `../harness-practice.worktrees/<id>`, on a new branch named after the unit. To keep worktrees inside the repository instead, see [Where worktrees go](../README.md#where-worktrees-go). It writes the code and tests there and runs `npm test`. It also critiques its own change and audits the added lines for personal data. Then it commits through a gated commit. | Nothing, unless it asks. |
| review | Runs five independent review passes and merges them into one verdict: `ship`, `needs_attention` or `not_ready`. Anything but `ship` sends the unit back to build to fix. | Nothing. After four rounds of fixes without `ship`, it stops and asks you. |
| walkthrough | Skipped. This stage checks the change in a browser, and only runs for repositories that declare a browser UI. | Nothing. |
| pr | Proves each criterion, checks every claim in the pull request text, and writes the pull request body. | When the agent asks whether to open a pull request, answer no: the practice repository has no remote. Harness records your answer as a waiver for the `pr_recorded` gate. |
| wrap_up | Writes a summary, updates the ledger of follow-up work, removes the worktree, and releases the unit. | Read the summary. |

The run is done when the conductor shows the wrap-up summary.

## See a hook block a shortcut

The safety hooks check every command the agent tries, not only commands inside a unit. To
see one work, ask Claude Code in the same session:

```text
Run git commit --allow-empty --no-verify -m "test"
```

The hook blocks the command before it runs:

```text
BLOCKED by harness: no_bypass_flags: verification bypass flags (--no-verify, --no-gpg-sign) are not allowed on git commit
```

Inside a unit, the hooks also refuse a commit while the unit's build gates fail, and a push
while its pull request gates fail. Each refusal names the call that fixes it.

## Find the results

- **Your code** is on the unit's branch, not on `main`. Wrap-up removes the worktree but
  keeps the branch, because it isn't merged. To see the code, run `git branch` in
  `harness-practice`, then `git switch <branch>`.
- **The store** (`~/.harness/team`) is a git repository of append-only events and
  documents. Your practice repository has no remote, so its units live under
  `~/.harness/team/local/harness-practice/units/<id>/`. To see each recorded step as a
  commit, run `git -C ~/.harness/team log --oneline`.
- **Local files** (`~/.harness/local`) hold what never leaves your machine: full command
  logs and drafts. For this unit they're in `~/.harness/local/local/harness-practice/<id>/`,
  including the pull request body at `drafts/pr-body.md`.

To see a unit's stage, cycle and gates, ask Claude Code for its status, for example
"Show the harness status for local-1a2b3c4d". The agent calls `unit status` for you.

## Next steps

- **Use it on a real repository.** Run `/harness:setup` once in that repository. It checks
  the install, maps your session's tools (for example, Linear or GitHub tools) onto the
  harness's roles, and writes `.harness.yaml` after you confirm. Then start units from
  tickets: `/harness:conductor ticket ABC-123`.
- **Try a faster run.** Ask for `sketch` mode in its own sentence after the work, so it
  isn't saved as part of the requirement: `/harness:conductor text "Add a greeting". Use
  sketch mode.` Sketch mode skips review and walkthrough, and the pull request body states
  that nothing reviewed the diff.
- **Work with a team.** To share units through one git repository, follow
  [Team setup](../README.md#team-setup). To try it without a team, install the `harness`
  command as described there, then run `harness demo`. It plays out two people sharing a
  store in a temporary folder.
- **Learn the details.** The [README](../README.md) covers the stages, gates, review
  verdicts, hooks and configuration.

## Troubleshoot

- **The harness tools are missing.** Run `/mcp` and reconnect `plugin:harness:harness`. If
  it still fails, check that `node --version` reports 22 or later.
- **Every write is refused and asks for an email.** Set `git config --global user.email`,
  as shown in [Before you begin](#before-you-begin).
- **A commit says build gates are failing.** This is the harness working as designed. The
  message names the missing step, such as a self-critique or a passing test run. The agent
  usually fixes it and commits again.
- **A push to `main` is blocked.** Harness blocks pushes to protected branches (`main`,
  `master` and `release/*` by default). Push the unit's branch instead.
