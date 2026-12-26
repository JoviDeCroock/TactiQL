---
'@tactiql/compiler': patch
---

Three errors now advise what works. A parameter typed `Pick<Todo, 'text' | 'note'>` that calls `todo.note({ … })`
(TACTIQL1016) is to be typed `Todo`. Data read of an object a helper spreads the props into (TACTIQL1001) is to be read of
the props. A function given beside data that a generic helper is refused (`group(connection, row)`, TACTIQL1007) is no
longer reported on its own.
