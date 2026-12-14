# Adopt urql

An app that already uses urql, with one screen moved to TactiQL: the way to try TactiQL without
moving anything else. A library: the book list and the author list stay on urql's `useQuery`
with `gql` documents; the book's details moved. All three run on the app's one client, with
urql's document cache or with Graphcache (`?cache=graphcache` in the address). TypeScript 5.9:
the app's `tsc` stays as it was, and the compiler runs on `tsrs`, which `@tactiql/compiler` brings.

## Read these first

1. [`src/before/BookDetails.tsx`](src/before/BookDetails.tsx): the screen as it was, a
   document, a result type and a loading and an error branch written by hand.
2. [`src/BookDetails.tsx`](src/BookDetails.tsx#L5-L21): the same screen on TactiQL. It reads
   `book.title`, `book.year`, `book.author.name` and how many books the author has; the
   mutation is a call. [`src/App.tsx`](src/App.tsx) renders it inside `QueryRoot` (which
   `tactiql init` wrote), under the app's own `Provider` ([`src/main.tsx`](src/main.tsx)).
3. [`src/client.ts`](src/client.ts#L10-L26): the app's client, unchanged but for
   `...graphcache` (the keys and possible types `tactiql codegen` writes), which `tactiql init`
   asked for when it found Graphcache.

The query the compiler wrote from the screen, and its mutation:

<!-- $ tactiql print src/BookDetails.tsx -->
```graphql
# BookDetailsQuery (query) in src/BookDetails.tsx
# id: 09860c32a01b08af422eea1a6d5ed4e6db39665231ec33d1ffb86b5da0df7205
# $id: ID! = id
# typenames: Author, Book
query BookDetailsQuery($id: ID!) {
  book_ddac779b: book(id: $id) {
    __typename
    author {
      __typename
      books {
        __typename
        id  # key
      }
      id  # key
      name
    }
    id  # key
    title
    year
  }
}
# why each field: pnpm exec tactiql print BookDetailsQuery --json --fields

# BookDetails_renameBookMutation (mutation) in src/BookDetails.tsx
# id: c5e0fe0ddb8ef7d124c7e971bd4bea5de9c01ee3b5f301a45bc1a3a5d936c6e8
# $id: ID! = id
# $title: String! = `${book.title} (revised)`
# typenames: Author, Book
mutation BookDetails_renameBookMutation($id: ID!, $title: String!) {
  renameBook(id: $id, title: $title) {  # the call
    __typename
    author {  # for other queries
      __typename
      id  # key
    }
    id  # key
    title  # for other queries
    year  # for other queries
  }
}
# why each field: pnpm exec tactiql print BookDetails_renameBookMutation --json --fields
# after renameBook, with Graphcache (mounted queries):
#   BookDetailsQuery: asked again when it shows no Book in Author.books: list of Book
# to ask fewer: carry in the result what they read, put what the call adds into its list with insert ({ into }), or give the call refetch: false (asks none) or refetch: ['Type'] (only the queries that can hold those types): pnpm exec tactiql agents mutations

```

## What is shared, and what to know

[`test/App.test.tsx`](test/App.test.tsx) runs each of these on both caches:

- **One client**: the TactiQL screen uses the client of the `Provider` above it, with the app's
  exchanges (an auth exchange included) and its cache.
- **Reads**: with Graphcache, the details of a book the list and the author list fetched come
  from the cache, no request (the app's `resolvers` say `book(id)` is `Book:id`). With the
  document cache, the TactiQL query is its own document and is sent, as a new `useQuery` would be.
- **A mutation on the urql side** (`useMutation(AddBook)`): the document cache asks again every
  query whose result has a `Book`, the TactiQL one too; Graphcache asks again what the app's
  `updates` invalidated, and the TactiQL query reads the author's books, so it is asked again too.
- **A mutation on the TactiQL side** (`mutation.renameBook`): Graphcache writes the `Book` it
  returns and the urql screens show the new title from the cache, no request; the document
  cache asks the urql screens' queries again, as after their own mutations. With Graphcache the TactiQL
  query is not asked either while it shows the book. `tactiql print` says when it would be: when
  the author's list of books it shows is empty. That list could be where the returned book
  belongs, and tactiql cannot tell from the schema that a renamed book stays where it was. A call
  that knows says so: with Graphcache, `mutation.renameBook({ id, title }, { refetch: false })`
  asks nothing more (with the document cache it would leave the urql screens' old titles too).
- **Going back**: import `before/BookDetails` in `App.tsx` again. Nothing else changed.

[`test/unit.test.ts`](test/unit.test.ts) is the app's CI: its tests, its `tsc` (TypeScript 5.9,
`skipLibCheck` off: the generated modules and TactiQL's types included) and `tactiql check`.
