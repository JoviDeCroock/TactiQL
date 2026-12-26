---
'@tactiql/compiler': patch
---

- Fixes that messages suggest compile as written: a cast is put in parentheses (`(t as Todo).id`), a missing object is written with the key fields of its own type, arguments name the variables of your code also inside an object or a list, and a wrapper around `mutation.move` types its parameters as the generated method does.
- TACTIQL1120 no longer offers to remove a method that `export { run }` or `{ run }` still names, and TACTIQL1020 no longer suggests `unknown` for a union.
- `pending['then']` with the key in a constant is read as `pending.then`: it was a warning.
- Messages say the config gives a type no key where it does, name the path a `lazy` loader leaves unwritten, and spell plurals and articles (`repositories`, `a User`).
- A file in a directory beside the project whose name starts with the project's (`app-ui` beside `app`) is printed with its whole path.
- TACTIQL1250 says to update Graphcache to version 9, the one the generated file is typed for.
