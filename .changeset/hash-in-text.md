---
'@tactiql/compiler': patch
---

A module the TypeScript program does not hold (`Badge.jsx` beside a `Badge.d.ts`) may have a `#` in its JSX text: `<b>#{n}</b>` made the build run until it was out of memory.
