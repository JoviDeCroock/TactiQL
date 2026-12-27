---
'@tactiql/compiler': patch
---

A read of query data after TypeScript has forgotten its type is now in the query, or an error names it. Before, the field was missing at run time and nothing was said. This covers:

- a `Map`, `Set`, list or record of `unknown` that one place puts data in and another reads through a cast;
- a context typed `any` whose provider is given an object holding data (`<Table.Provider value={{ row }}>`) by a generic component, or by one that types the data by some of its fields;
- a prop typed `any` or `unknown` that a generic component hands its data to;
- an object or a list holding data that is handed to a function or a component at a place typed `any`;
- `children.props` typed by the code that reads it, or cast;
- a generic function that gives its argument back as `any`.

The error is `TACTIQL1007` in most of these. Give the container, the context or the prop the data's type to fix it.
