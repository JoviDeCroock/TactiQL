---
'@tactiql/runtime': patch
---

Three fixes for server rendering and tests. `hydrationStream().into()` puts the scripts of the first flush in the document's `<head>` also when React's buffer ends inside `</head>`; they came after `</html>` then, and the page could ask again for what the server had sent. A client that replaces another of the same session under a mounted `<Hydrate>` gets the later parts the server streams, where it asked for the query again. `mockLive(feed, undefined, { loading: true })` goes on loading when a reader leaves, until it is undone.
