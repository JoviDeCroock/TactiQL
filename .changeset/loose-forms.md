---
'@tactiql/compiler': patch
---

Query data at a place typed by some of its fields (`account: { slug?: string; name?: string }`) and then read past that type no longer loses the field without a word. The query now asks for it, or the check reports an error, also where the data goes through: a callback parameter, prop, child or tagged template typed `any`; a list, map, set, state, ref or memo typed `any`; a class it is given to; a default value, a getter, `??=`, `||=`, `yield` or `throw`; an object nested up to four deep; and a key that is cast through a const or a list (`(['imageUrl'] as (keyof Known)[]).map((key) => account[key])`).

The same forms are followed for data put into a member typed `unknown` (`location.state`), and an object nested too deep in one place no longer makes a later one an error.

`{ ...artist, [key]: value }` with a `let key` that a callback changes no longer drops the field TypeScript last saw in `key`.

Programs that lost such a field may meet an error where they had none, mostly TACTIQL1007 or TACTIQL1013. Its message names the place to type.
