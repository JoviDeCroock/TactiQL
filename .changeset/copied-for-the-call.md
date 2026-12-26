---
'@tactiql/compiler': patch
---

What a callback of `api.query()` uses from around the call is as it was at the call in more forms. An object handed on by `let`, by a default or by `??`, and then read inside, is copied as one named by `const` is. A variable around the call that the callback assigns in a pattern or in the head of a loop (`[first] = rows`, `for (row of rows)`) is assigned, not its copy.

An object the callback hands on in place (`JSON.stringify(settings.nested)`) is not copied inside, so a condition on it (`settings.nested.on ? query.todo(...) : null`) no longer leaves the field out of the request: the object could change while the request was on its way, and the field was missing then.
