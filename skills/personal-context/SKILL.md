---
name: personal-context
description: Use when looking up the user's history, previous work or conversations, personal records, finances, accounts, devices, homelab, or circumstances, including when a request implicitly depends on them.
---

# Personal context

Run `git -C ~/notes pull --no-rebase --ff-only`, then read
`~/notes/technology/agents/access/data-tools.md`. It maps each kind of personal
data to the command that opens it and the document that explains it.

- Pick every source that fits the question, and open its linked document before
  querying it. "My history" means past work across all agents and projects, not
  only this one. "My data" means records about the user.
- Search before asking the user for something these sources may hold.
- A past conversation shows what was said then. Check decisions and current
  state against notes, the repository, or the live source.
- Say which sources the answer came from and how recent they are. If a source
  failed or was skipped, say so; finding nothing in one place does not mean it
  never happened.
- When the map is wrong or missing a source, fix it through the `notes` skill.
