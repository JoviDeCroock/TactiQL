---
'@tactiql/compiler': patch
---

Calls of one subscription field in one component or hook with the same arguments (the same literals, or the same variables) are one operation and open one stream; each call keeps its own value and options.
