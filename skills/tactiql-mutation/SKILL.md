---
name: tactiql-mutation
description: Implement a TactiQL mutation, optimistic edit, list insertion or removal, or diagnose which queries refresh after a write.
---

# Change data with TactiQL

Inspect the mutation field's return type in the schema and the list read in the screen. In a component, call `startMutation()` from the generated schema module during render. Invoke the field directly in the event handler. Arguments are evaluated when the handler runs. An optimistic patch makes sense when the screen can predict the new value. When the server decides it, use pending state and render the returned value.

- **Edit a keyed object.** For a field that returns a Todo, use the result shape, e.g. `mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, status: 'DONE' } })`. If the result wraps the object, nest the patch under the payload field. Supply configured key fields. Write the patch as an object literal so the compiler can see the writes.
- **Add a row.** Set `insert.into` to the query's list read or the feed and give `insert.value` every field the rows read. Use the generated `temporaryId()` for a new ID while the server assigns one. For a list reading just id and text, the option is `{ insert: { into: query.todos({ limit }), value: { id: temporaryId(), text } } }`. Match the arguments of the list on screen. TACTIQL1129 identifies the reader of a missing field.
- **Remove a row.** Use `{ remove: todo }` for the keyed object across lists, or `{ remove: { from: feed, value: todo } }` for one feed. A Boolean success result alone gives the cache no object identity.
- **Handle failure.** The field call resolves to the returned root field and can reject. Use the generated `useAction` when the screen needs pending and error state around a handler.

In the app directory, run `npx --no -- tactiql check --json`, then `npx --no -- tactiql print <mutation-name>` using the name from check. Inspect selected fields and the reasons for refetching before overriding `refetch`. For an optimistic edit, test the row while the request is pending, then check the confirmed result or the rollback after rejection. For scalar patches, payloads, and Graphcache behavior, read `npx --no -- tactiql agents mutations`.
