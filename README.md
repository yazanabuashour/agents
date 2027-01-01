# agents

Personal instructions, skills, and workflow helpers for Pi, Codex, Claude Code,
OpenCode, and Antigravity. [Pi extensions](https://github.com/yazanabuashour/pi)
live in a separate repository.

## Install and update

Requires Linux, Git, and Python 3.9+. Preview the install plan, check for drift,
or apply it:

```sh
scripts/install-local          # preview
scripts/install-local --check  # exit nonzero if anything is pending
scripts/install-local --apply  # install and reconcile owned paths
```

`scripts/install-local` copies exported files and links each harness to
`~/.agents/AGENTS.md`:

| Source | Installed path |
| --- | --- |
| `instructions/AGENTS.md` | `~/.agents/AGENTS.md` |
| `skills/<name>/**` (with `SKILL.md`) | `~/.agents/skills/<name>/**` |
| `bin/*` (regular files) | `~/.local/bin/*` |
| `src/**/*.ts` | `~/.local/lib/agents/**` (with generated `package.json`) |

| Harness | Instruction link | Skill discovery |
| --- | --- | --- |
| Pi | `~/.pi/agent/AGENTS.md` | `~/.agents/skills` |
| Codex | `~/.codex/AGENTS.md` | `~/.agents/skills` |
| Claude Code | `~/.claude/rules/personal.md` | Per-skill links in `~/.claude/skills` |
| OpenCode | `~/.config/opencode/AGENTS.md` | `~/.agents/skills` |
| Antigravity | `~/.gemini/AGENTS.md` | `~/.agents/skills` via generated `~/.gemini/config/skills.json` |

Ownership state lives in `$XDG_STATE_HOME/agents/installed.json` (default
`~/.local/state/agents/installed.json`). Re-running `--apply` reconciles added,
renamed, and retired exports while refusing to overwrite locally modified files.
Existing sessions are not reloaded; start a new session to pick up changes.

## Check and develop

Requires Linux, Bash, Git, Python 3.9+, PyYAML, Node 24+, npm, ShellCheck, and `shfmt`.

```sh
npm ci
scripts/check
```

### Helpers

- `bin/checkpoint-review`: runs parallel read-only Claude Code (`claude`)
  reviewers against a Git delta; see `bin/checkpoint-review --help` and
  [skills/checkpoint-review/SKILL.md](skills/checkpoint-review/SKILL.md).
- `bin/browser-task`: keep each task's tabs in the shared browser separate, close them afterward,
  and hand the browser to a person.
  Requires Linux, Node 24+, `XDG_RUNTIME_DIR`, and the configured agent-browser CLI.
- `bin/look-back`: compares recent tool use, failures, Claude spend, and the
  user's own messages with the period before. Requires Node 24+ and ripgrep.
- `bin/colab-alloc`: allocates a Colab GPU via the Public API (`colaboratory.googleapis.com`)
  with fallback pools and registers it in `google-colab-cli`. Requires `google-colab-cli`
  and a configured GCP project number (`COLAB_USER_PROJECT` or `~/.config/colab-cli/user-project`).
- `bin/colab-stage`: mints pre-authenticated Google Drive resumable PUT URLs for Colab VMs
  (zero credentials on the VM) and lists, downloads, or removes staged artifacts in `colab-staging/`.
  Requires `google-colab-cli`, `drive.googleapis.com` enabled on the configured GCP project, and
  `COLAB_USER_PROJECT` or `~/.config/colab-cli/user-project`.

## License

[MIT](LICENSE).
