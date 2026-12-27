---
'@tactiql/compiler': patch
---

A key cast to one of a type's names no longer loses its field without a word when the cast is somewhere else. For `account[by]`, with `account` typed by some of its fields, the check now looks at what `by` is given: a `const`, list or object of another module (`export const key = 'imageUrl' as keyof Known`), a prop (`<Avatar account={account} by={'imageUrl' as keyof Known} />`), a parameter, a state and its setter, a loop, or what a function returns. Where one of them casts a name the type does not have, the query asks for that field too. Where the compiler cannot tell the name, the read is TACTIQL1013: name the field in the type, or read it by name.
