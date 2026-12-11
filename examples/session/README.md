# Session

Sign-in and sign-out with `connect(signal)`: the client is a signal of the token, and the
api follows it (Preact, `signals: true`). An in-page server ([`src/server.ts`](src/server.ts))
has two users, and its `viewer` is whoever the request's token belongs to. Sign in as Alice
or Bob, switch while the notes are on screen, add a note and switch before it is answered,
sign out.

## Read these first

1. [`src/session.ts`](src/session.ts#L5-L29): the token, a client per token made by
   `connect(options)` (a new account starts with an empty cache, and a `<Hydrate>` can
   restore into it), `connect(session)` given the signal itself, and `me`, a live query
   that follows it.
2. [`src/App.tsx`](src/App.tsx#L18-L35): components run on the session's client (the
   Provider gets the signal's value), or nothing while signed out.
3. [`test/rules.test.tsx`](test/rules.test.tsx): the [guide's rules](../../docs/guide/definitions.md#sign-in-and-sign-out-connectsignal) for `connect(signal)`, one
   test each, with `requestLog` saying `client` for the new account's first request.

The main screen, [`src/Notes.tsx`](src/Notes.tsx): what it reads is merged into the query of
the definition `viewer`, which it [asks again every 30 seconds](src/Notes.tsx#L12) (`pollInterval`:
a note added on another device shows), and its mutation. `addNote` returns a payload wrapper,
`{ note, userErrors }`: a text the server cannot take (empty, or over 80 characters) adds no
note, and the form shows the message of the `userErrors` entry for its field next to it
([`test/Notes.test.tsx`](test/Notes.test.tsx), on the fixture client: the refused text
asks nothing again, the added note asks the list again; a poll tick shows a note added elsewhere).

<!-- $ nogql print src/Notes.tsx -->
```graphql
# Notes_add_addNoteMutation (mutation) in src/Notes.tsx
# id: 2a3a04769831ac75100d02aef48700c2966445f5f3d25ef2dd0fb8a753cd6e36
# $text: String! = text
# typenames: AddNotePayload, Note, UserError
mutation Notes_add_addNoteMutation($text: String!) {
  addNote(text: $text) {  # the call
    __typename
    note {
      __typename
      id  # key, for other queries
      text  # for other queries
    }
    userErrors {
      __typename
      field
      message
    }
  }
}
# why each field: nogql print Notes_add_addNoteMutation --json --fields
# after addNote, with urql's document cache (mounted queries):
#   session_viewerQuery: asked again: list of Note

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
