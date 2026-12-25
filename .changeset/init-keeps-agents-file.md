---
'@tactiql/cli': patch
---

`tactiql init` no longer removes your own text from an `AGENTS.md` where the end marker of its section was deleted or where a sentence names the markers, and leaves a file that is not UTF-8 as it is.
