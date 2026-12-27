---
'@tactiql/compiler': patch
---

A function kept in a list, a Map, a class, a context, a store or a prop is followed where it is called by a type written apart from it (`this.listeners.forEach((listener) => listener(todo))`, `columns[0].cell({ row })`, `bus.emit(todo)` of a generic class): what it reads past that type is fetched, or reported. It was silently missing from the query. Two such tables of one shape no longer share each other's fields, nor report errors about each other.
