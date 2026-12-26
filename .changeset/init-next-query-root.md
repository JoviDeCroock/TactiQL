---
'@tactiql/cli': patch
---

In a Next.js app, the `QueryRoot.tsx` that `tactiql init` writes is a client component. Rendered from a server component it answered with a 500, because its `fallback` is a function. In an app you set up earlier, add `'use client';` as the first line of that file.
