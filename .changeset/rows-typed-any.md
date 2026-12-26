---
'@tactiql/compiler': patch
---

A function that gets schema data as `any` on its way from the data to it is an error, where what it read was left out of the query without a word:

- a package that is given your rows and calls a function beside them with a value it types `any` (`columns: { render(row: any): ReactNode }[]`) is TACTIQL1352 where that function reads a name of a field of the rows. Type the parameter as a row and the field is selected.
- a function that comes in as a parameter or a prop typed with an `any` parameter and is handed on by name (`items.map(render)` of `render: (item: any) => ReactNode`) is TACTIQL1160, as calling it (`render(items[0])`) already was. In a function or component generic in the data it is TACTIQL1007 or TACTIQL1352.
