---
'@tactiql/compiler': patch
---

A generic `pick(obj, keys)` that copies each key in a `for (const key of keys)` loop selects the fields the call names, as one written with `Object.fromEntries(keys.map(...))` does, for a list or rest keys. Where the function adds to the list of keys, hands it to a function that may change it, or assigns the loop's key, TACTIQL1013 now says which line does it; before, a list changed that way in a `map` helper fetched only the keys the call wrote.
