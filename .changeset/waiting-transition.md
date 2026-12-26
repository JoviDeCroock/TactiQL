---
'@tactiql/runtime': patch
---

A component that renders while a transition of it waits for other arguments (typing in a search field while the last search is on its way) no longer asks again for what is on screen. With `requestPolicy: 'cache-and-network'` it asked once per answer, in a loop, until the transition was done. And a request with `partial: true` whose answer has an error under its data is sent once with `cache-and-network` and `network-only`, not twice.
