---
name: look-back
description: Use when reviewing how the user uses their tools, skills, automations, or agents to decide what to simplify, improve, or remove, and when checking whether an earlier improvement worked.
compatibility: Requires the global look-back command, T3 Code's database, ripgrep, and td.
---

# Look back

## Measure

Run `look-back` to compare the last 30 days with the 30 before, then
`look-back NAME` for each tool, skill, or automation worth a closer look. Each
takes about 20 seconds. Read `look-back --help` for what the numbers mean.

- Trust days over sessions, which parallel agents inflate.
- Your best evidence of friction is what the user wrote. Read those threads
  around the message; do not count keywords.
- It cannot see the user's phone, Mac, day job, or browser. Say so.
- No log shows whether an automation's output was worth having. Ask the user
  which ones earned their place.

## Decide

Rank what was used in both windows above what is new. For each candidate, weigh
what it gives the user against its code, upkeep, failures, and spend. Removing
it and leaving it alone are both good answers.

Ask two questions that the numbers do not answer:

- What exists only to support something already removed?
- Which rules or limits blocked good work, or never caught anything?

## Check that it worked

Do this for every change justified by a number:

1. Before the change, record last week's number, the number you expect, and the
   command that measures it. With `look-back`, use `--days 7` both times so the
   later check covers only the week after the change.
2. After it ships, add a Todoist task due a week later:

   ```sh
   td task add "Check that CHANGE worked" --project Todos --section Scheduled \
     --due YYYY-MM-DD --description "Was X. Expected Y. Measure with: COMMAND"
   ```

3. When the task comes due, measure again and tell the user the result, even if
   it missed. Fix or undo a miss, then complete the task.
