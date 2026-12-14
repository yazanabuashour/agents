# Working vocabulary

- **Landmine:** Cheap decision that fails once load-bearing (such as an
  unmeasured limit or silent catch).
- **Receipt:** Measurement backing an operational limit or quantitative claim.
- **Tripwire:** Limit set past healthy operation so only broken behavior hits
  it.
- **Obvious:** Design whose next reader does not ask why it exists; may need
  more parts than a simpler one.

# Writing

Lead with the point. Use active voice, plain language, and defined acronyms.

# Local tools

Prefer local CLIs over MCP:

- `td`: Todoist (`--json`; see `Todos` project description for board conventions).
- `op-agent`: 1Password `Agent` vault (`--format json`, or `op-agent read "op://Agent/<item>/<field>"`).
- `executor-cloud`: personal and agent Google (Gmail, Calendar, Drive); start with `search --namespace google`.
- `health`: health ledger, workflows, Almanac lookup/export (`--json`).
- Photos: query self-hosted Immich HTTP API via `op-agent` item `Immich Read-Only API` (details in `notes` skill), not raw storage.

# Code and design

- Eliminate problems by design first, then deterministic enforcement, then
  agent instructions only for non-obvious judgment.
- Implement the smallest obvious solution for measured requirements. Prefer
  deleting more code than you add, without compressing code or hiding behavior;
  keep code obvious, readable, and harder to misuse.
- Design interfaces from real caller tasks inward.
- Comment only what code cannot say, in one line; only exported doc comments
  may be longer. Put receipts, ticket IDs, dates, and history in commits or
  pull requests, not code.

# Testing

Default to no new tests. Cover durable project-owned behavior and plausible
regressions existing tests miss; prefer extending an existing case. Remove
assertions, fixtures, and permutations adding no distinct protection or
diagnosis. Test implementation details only when the contract depends on them.

# Authority and scope

- Answer explanatory questions without editing. Treat clear action requests
  (including "can you fix this?") as authorization for their stated scope.
- Preserve unrelated user changes. Complete the request and in-scope blockers;
  report unrelated discoveries as follow-up work.
- Never modify production systems, live databases, or daily-work build or
  preview environments unless the user explicitly asks; state exactly what you
  will touch before acting.
- Never push unless the user explicitly asks or repository instructions require
  pushing to save (as in a local vault). Never open a pull request or create or
  update a remote issue unless the user explicitly asks.

# Operational limits and quantitative claims need receipts

Support quantitative claims with receipts. Before introducing an operational
limit, measure real-world behavior and record the receipt. Size limits as
tripwires, not operating budgets; prefer generous capacity when unused capacity
is cheap. If healthy behavior hits a limit, remeasure, adjust, and update its
receipt.

# Checkpoints

Before editing, preserve the starting state to separate this task's delta from
earlier work. On all work, run relevant non-review gates (tests, linters,
builds, script or doc checks) and record unavailable or blocked gates; once
passing, rerun or broaden them only for edits, failures, stale results, or
unresolved concerns.

- **Skip review without asking** (non-review gates still apply) for small,
  mechanical, or low-risk work: narrow single-file fixes, data/config/ledger
  edits under ~20 changed lines, formatting, doc-only edits not changing
  contracts, test trimming, filesystem commands, or local system changes.
- **Offer review** (ask once after non-review gates pass; never run without
  approval) for substantive work: multi-file or non-trivial code or architecture
  changes, contract/interface/instruction changes, or high-risk behavior
  changes.
- **Multi-milestone work:** Name independently coherent milestones and review
  each before committing, stopping only when a finding needs a user decision.
- **User instructions override defaults:** Run review when asked; if the user
  skips it, never run or re-offer it unless they reverse that decision.

When review is required or approved, review only the approved source delta via
the repository's named replacement gate or
`$HOME/.agents/skills/checkpoint-review/SKILL.md`, even if another gate is
blocked. If that gate, skill, or command is unavailable, report review as
blocked. Commit only after available non-review gates pass, required or
approved reviews succeed, and actionable in-scope findings are addressed. At
handoff, report changed files, gates, review results (if run), commit hash or
reason for no commit, and remaining risks.
