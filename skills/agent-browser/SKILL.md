---
name: agent-browser
description: Use for browser automation, screenshots, extraction, web-app testing, Electron interaction, and cloud-browser workflows; also when standard web search or retrieval fails or misses content.
compatibility: Requires browser-task, browser-receipt, and the stock agent-browser CLI. Shared tasks require the configured local Chromium service.
---

# agent-browser

Discovery guidance adapted from [Vercel's agent-browser](https://github.com/vercel-labs/agent-browser),
Copyright 2025 Vercel Inc., under [Apache-2.0](LICENSE). Modified to trim upstream
instructions and add personal browser ownership and authentication policy;
provenance is recorded in [SOURCE.json](SOURCE.json).

Report a missing dependency rather than installing software or changing authentication.

## Load only the guidance needed

Before browser interaction, load `agent-browser skills get core` once per
workflow. Use `agent-browser skills get core --full` only for missing reference
details; do not preload it. These guides match the installed CLI version.
Use the workflow below instead of the guide's generic session and cleanup examples.

For specialized tasks, find the relevant guide with `agent-browser skills list`
and load it with `agent-browser skills get <name>`.

## Research and interaction

- **Public read:** use search, fetch, or a documented feed or API if it can verify the result.
- **Rendered or signed-in work:** use the shared browser when the read route falls short or the task needs interaction. It uses your signed-in state, including on public pages.
- **Clean or test work:** use the explicit isolated route below. Preserve automation and benchmark isolation.

Read saved screenshots with your image-reading tool. Use desktop input only when
browser commands cannot perform the interaction. Use normal UI for access checks;
ask for help if you cannot continue within the site's access controls.

After each site action in the workflow, use `browser-receipt record` to
record the verified outcome, blocker, and recovery. Use `--scope` for a
`browser-task` ID, or `--route` otherwise. Use non-sensitive site and action
aliases and report only observed challenges and retries; leave unknowns unknown.

## Shared browser

For one command, use `browser-task once <command>`. For interactive work, keep
one `browser-task start` ID and use `browser-task do ID <command>` for stock page
commands. Use `browser-task --help` for owned tabs and finish with
`browser-task finish ID`. Only after browser commands, vault sign-in, and normal
UI cannot continue and a task must wait for a person, keep its ID for the
handoff; when `browser-takeover` is installed, run `browser-takeover start` to
share the Tailnet noVNC URL for `:97` and `browser-takeover stop` when done. The
task ID does not isolate login or storage. If the shared service is unavailable, report it; don't change its configuration or use `close --all`.

For explicitly clean browsing, use a fresh session and an empty JSON file via
`--config` on every command, with inherited browser overrides cleared. This
launches a separate temporary browser.

For vault sign-in, run `auth login <name> --credential-provider vault --item
<agent vault item>` as a page command. The password goes from the vault to the
page, not through you. For manual sign-in, wait until all browser workflows finish, run
`systemctl --user stop agent-browser.service`, sign in with
`chromium --user-data-dir="$HOME/.local/share/agent-browser/profiles/personal"`
on the desktop, close it, then start the service again.
