---
name: tactiql-server
description: Fetch TactiQL data in a Next.js App Router server component, share it with a live client component, or scope an API client to a signed-in request.
---

# Fetch on the server

Use the app's schema module and Next.js integration (`withTactiql()`, `serverComponents: true`). Define the query once in a shared module, e.g. `export const bookById = defineQuery((query, id: string) => query.book({ id }))`, adapting the field to the app's SDL.

- For server-rendered data, create the API inside a React `cache(() => connect({ url }))` factory. Call `await getApi().fetch(bookById, id)` in the server component. A client component receiving that result as a prop gets a snapshot.
- For a screen that must update after edits, render a client component inside `<Hydrate api={api}>` from `@tactiql/runtime/react`. In its `'use client'` module, call `startQuery(bookById, id)`. Both sides must use the same definition and argument. Set the boundary's `url` if the browser reaches GraphQL at a different address.
- For signed-in data, read credentials from the incoming request inside the request-scoped factory. Before enabling visitor queries in the server HTML pass, read `npx --no -- tactiql agents auth` in the app. Use `clientComponentsAsVisitor` only with that visitor's credentials. A privileged service token must stay separate. Keep server secrets out of client modules.
- For a server action, return the changed object and call `api.accept(result)` on the browser API when mounted readers need the change. The installed CLI's `npx --no -- tactiql agents server-components` has the server action and hydration examples.

Verify a cold navigation and a subsequent edit. The initial result should arrive in the server render, the hydrated client should reuse it, and the mounted live view should reflect the edit. For session-sensitive pages, check with two distinct visitors.
