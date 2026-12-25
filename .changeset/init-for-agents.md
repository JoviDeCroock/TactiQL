---
'@tactiql/cli': patch
---

`tactiql init` sets an app up for coding agents: a section of at most 15 lines in `AGENTS.md` (and in a `CLAUDE.md` that does not import it) that says when to use TactiQL, when not to, what to copy and how to check it, and skills in `.claude/skills` and `.agents/skills`. In a new setup it also writes the first component it used to print. Run it again in an app that has TactiQL to add the section and the skills, in place of the long guide `init --agents` wrote; `--no-agents` leaves them out.
