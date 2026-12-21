# Session

Sign-in and sign-out with `connect(signal)`: the client is a signal of the token, and the
api follows it (Preact, `signals: true`). An in-page server ([`src/server.ts`](src/server.ts))
has two users, and its `viewer` is whoever the request's token belongs to. Sign in as Alice
or Bob, switch while the notes are on screen, add a note and switch before it is answered,
sign out.

## Read these first

1. [`src/session.ts`](src/session.ts#L5-L31): the token, a client per token made by
   `connect(options)` (a new account starts with an empty cache, and a `<Hydrate>` can
   restore into it), `connect(session)` given the signal itself, and `me`, a live query
   that follows it.
2. [`src/App.tsx`](src/App.tsx#L18-L35) gives the Provider a new client and key on
   sign-in. Type a note as Alice and switch to Bob without saving. The client
   loads Bob's notes and the key gives him a fresh form, including its errors.
3. [`test/rules.test.tsx`](test/rules.test.tsx): the [guide's rules](../../docs/guide/definitions.md#sign-in-and-sign-out-connectsignal) for `connect(signal)`, one
   test each, with `requestLog` saying `client` for the new account's first request.

The main screen, [`src/Notes.tsx`](src/Notes.tsx): what it reads is merged into the query of
the definition `viewer`, which it [asks again every 30 seconds](src/Notes.tsx#L13) (`pollInterval`:
a note added on another device shows), and its mutation. `addNote` returns a payload wrapper,
`{ note, userErrors }`: a text the server cannot take (empty, or over 80 characters) adds no
note, and the form shows the message of the `userErrors` entry for its field next to it
([`test/Notes.test.tsx`](test/Notes.test.tsx), on the fixture client: the refused text
asks nothing again, the added note asks the list again; a poll tick shows a note added elsewhere).

<!-- $ tactiql print src/Notes.tsx -->
```graphql
# Notes_add_addNoteMutation (mutation) in src/Notes.tsx
# id: 7c627f72c37c2c18ed01c0fa3136472edeb02f491022732caf0b6a93788bac98
# $text: String! = text
# typenames: AddNotePayload, Note, UserError
mutation Notes_add_addNoteMutation($text: String!) {
  addNote(text: $text) {  # the call
    __typename
    note {
      __typename
      id  # key
    }
    userErrors {
      __typename
      field
      message
    }
  }
}
# why each field: pnpm exec tactiql print Notes_add_addNoteMutation --json --fields
# after addNote, with urql's document cache (mounted queries):
#   session_viewerQuery: asked again: list of Note
# to ask fewer: carry in the result what they read, put what the call adds into its list with insert ({ into }), or give the call refetch: false (asks none) or refetch: ['Type'] (only the queries that can hold those types): pnpm exec tactiql agents mutations

# Notes_viewer in src/Notes.tsx (merged into the query of the definition viewer: its fields are in session_viewerQuery; not sent as a fragment)
fragment Notes_viewer on User {
  __typename
  id
  name
  notes {
    __typename
    id
    text
  }
}
```
