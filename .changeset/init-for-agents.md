---
'@tactiql/cli': patch
---

`tactiql init` tells coding agents that an app has TactiQL: a section of at most 15 lines in `AGENTS.md` (and in a `CLAUDE.md` that does not import it) says when to use it, when not to, what to copy and how to check the work. Run it again in an app that has TactiQL to add the section; it takes the place of the long guide `init --agents` wrote. `--no-agents` leaves it out, and `--skills` also writes skills to `.claude/skills` and `.agents/skills`. In a new setup `init` writes the first component it used to print, with a limit where the field takes one.
