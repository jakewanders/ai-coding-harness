# Brief header contract `harness-brief/1`

Every `unit brief` response opens with a fenced `yaml` block. Its first key is always
`contract: harness-brief/1`. A skill reads this block before any prose; if the contract
string is not the one it was written against, it stops and reports rather than guessing.

```yaml
contract: harness-brief/1
unit: ABC-123
mode: thorough
stage: build
repo: example.test/owner/name
worktree: ~/code/name-ABC-123
base_branch: main
root: /abs/plugin/root
roles:
  tracker: [mcp__tracker__get_issue]
  codehost: unwired
  docs: unwired
  design: unwired
  chat: unwired
  reviewbot: unwired
capabilities:
  isolation: worktree
  browser_ui: true
gates:
  - { id: self_critique_recorded, severity: block, status: pass }
docs:
  - /abs/path/to/convention.md
config_errors:
  - { file: ~/.harness/config.yaml, path: modes.default, line: 4, message: unknown mode }
```

## Keys

| Key | Type | Meaning |
|---|---|---|
| `contract` | literal `harness-brief/1` | Contract version. Bumped only on an incompatible change. |
| `unit` | string | Unit id: a ticket key such as `ABC-123`, an id you chose, `pr-<n>` for a pull request, or `local-<8 hex>` for a source with no key, such as plain text. The literal `(none)` for a flow with no unit, such as `setup`. |
| `mode` | string | Resolved run mode name: `thorough` or `sketch` (the built-in modes), or a custom mode from config. `thorough` when there is no unit. |
| `stage` | string | Stage (`define`, `build`, `review`, `walkthrough`, `pr`, `wrap_up`) or flow (`conductor`, `batch`, `screen`, `inspect`, `respond`, `aftercare`, `setup`) this brief was rendered for. |
| `repo` | string | Repo namespace in lower case, derived from the remote, or from the directory name when there is none. |
| `worktree` | string or null | Home-relative path of the unit's worktree, `null` when working in place. |
| `base_branch` | string | Branch the unit will merge into. |
| `root` | string | Absolute plugin install root. Prose refers to it as `@root/`. |
| `roles` | map of role → list of tool names or `unwired` | Which session tools fill each capability role: `tracker`, `codehost`, `docs`, `design`, `chat`, `reviewbot`. A role's list joins the tools of all its operations (for example, fetch and comment), without duplicates. |
| `capabilities` | map | The repo profile's capabilities: `isolation` (`worktree` or `branch`), `worktree_dir`, `browser_ui`, `contracts`, `component_library` and `daemon_warmup`. Only the ones set appear; `{}` when none are. |
| `gates` | list of `{ id, severity, status }` | Gates for this stage. `severity` is `block`, `warn`, or `off`; `status` is `pass`, `fail`, or `n/a`. |
| `docs` | list of paths | Convention documents that kits selected for this unit, by repo tags and capabilities. Empty when no kit document matches. |
| `config_errors` | list of `{ file, path, line, message, valid_keys? }` | Problems found while loading configuration layers. Never silently dropped. |

After the header come, in order: the role-wiring block (`## Roles`), any configuration
problems in prose, the mode block (`## Mode`), the source and requirement block, the
stage-specific material, then a closing stop banner (left out when the brief is requested
with `quiet: true`).
