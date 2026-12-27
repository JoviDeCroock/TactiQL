---
'@tactiql/compiler': patch
---

Code that was refused now compiles, with every field it reads in the query:

- A generic helper that takes a structure around its type parameter, like Relay's `extractNodes(connection)`,
  `nodesOfEdges(connection?.edges)` or `group(source, (row) => row.name)`.
- A helper that returns its props with more beside them: `const { account: { name } } = withExtra(props)`, where `withExtra`
  returns `{ ...props, extra }`. A field written over the spread (`{ ...run, status: run.other }`) is no longer fetched.
- `rows[0] = account` into `const rows = []`, as `rows.push(account)` did already.
- A column's method (`{ header: 'Name', cell(info) { return info.row.original.name; } }`), as the arrow did already.
- `render={() => 1}` given to a generic component of your own that types `render` as `any`.
- A page function of a feed that fills a list in a variable and returns it.
- `Object.keys(account).map((key) => account[key as keyof Known])`.

Errors with advice that did not work now have advice that does. A field with arguments called of a `Pick` of a schema type
is one error (TACTIQL1016), where the field is called, and it says to take the schema type. Data put in a list without a
type (TACTIQL1007) names the type to give the list.

New errors: keys of another object cast to the data's own (`Object.keys(LABELS) as (keyof Known)[]`, where `LABELS` may have
names the type does not) are TACTIQL1013. Before, a field read that way could be missing from the query without a word.
