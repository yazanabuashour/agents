---
name: agent-browser
description: Use for browser automation, screenshots, extraction, web-app testing, Electron interaction, and cloud-browser workflows; also when standard web search or retrieval fails or misses content.
compatibility: Requires browser-task and the stock agent-browser CLI. Shared tasks require the configured local Chrome service.
---

# agent-browser

## Load only the guidance needed

Before browser interaction, load `agent-browser skills get core` once per
workflow. Use `agent-browser skills get core --full` only for missing reference
details; do not preload it. These guides match the installed CLI version.
Run their commands through `browser-task do ID` as shown below.

For specialized tasks, find the relevant guide with `agent-browser skills list`
and load it with `agent-browser skills get <name>`.

## Choose a route

- **Public read:** use search, fetch, or a documented feed or API if it can verify the result.
- **Rendered or signed-in work:** use the shared browser. It carries the user's sign-ins, including on public pages.
- **Amazon prices:** use keepa.com, not amazon.com. Search by name at `https://keepa.com/#!search/1-<words>` or open `https://keepa.com/#!product/1-<ASIN>`.
- **Clean or test work:** use a fresh `--session` and an empty JSON file via `--config` on every command. This launches a separate temporary browser, which protected sites may block.

Read saved screenshots with your image-reading tool.

## Shared browser

Every agent shares one signed-in Chrome. Keep your tabs in a task:

```sh
id=$(browser-task start)
browser-task do $id open https://example.com
browser-task do $id click @e3 --observe
browser-task finish $id
```

`do` takes any stock command, including `tab`. For a single command, use
`browser-task once <command>`. `--observe` reports what an action changed; if
nothing changed, the click may have been lost, so check the page before
repeating it. Never run `close --all`: it disconnects every agent.

- **Access check:** wait 10 seconds, since many clear on their own. Then use the page's own control, such as its checkbox, in the same tab.
- **Sign-in:** run `auth login <name> --credential-provider vault --item <agent vault item>` as a page command. The password goes from the vault to the page, not through you. For a one-time code, run `op-agent item get <item> --vault Agent --otp`.
- **Needs a person:** if a check stays, or only the user can sign in, run `browser-task takeover $id` and send them the link. It opens on your tab, works from any of their devices, and never expires. Keep the task open until they reply.
