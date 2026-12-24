---
'@tactiql/compiler': patch
'@tactiql/vite-plugin': patch
'@tactiql/unplugin': patch
---

A part of a file that a code splitter takes out is compiled, such as a route's component in TanStack Start: it no longer fails with "startQuery() reached the runtime without being compiled". Where another plugin cut the file before TactiQL saw it, the build says so.
