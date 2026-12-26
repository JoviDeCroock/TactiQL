---
'@tactiql/compiler': patch
---

Items a `flatMap` callback spreads beside an object it writes (`[{ item: todo }, ...more]`) are followed: the fields read of the result are fetched for both.
