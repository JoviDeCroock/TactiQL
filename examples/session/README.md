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
3. [`test/rules.test.tsx`](test/rules.test.tsx): the README's rules for `connect(signal)`, one
   test each, with `requestLog` saying `client` for the new account's first request.

The main screen, [`src/Notes.tsx`](src/Notes.tsx): what it reads is merged into the query of
the definition `viewer`, and its mutation:

<!-- $ nogql print src/Notes.tsx -->
```graphql
# Notes_addNoteMutation (mutation) in src/Notes.tsx
# id: 44a90ff29e8fe4dea4940bd8b30a4f4e3c62fdfd66f1833c12eaa361a55bd8cf
# $text: String! = `A note of ${user.name}`
# typenames: Note
mutation Notes_addNoteMutation($text: String!) {
  addNote(text: $text) {  # the call
    __typename
    id  # key, for other queries
    text  # for other queries
  }
}
# why each field: nogql print Notes_addNoteMutation --json --fields
# after addNote, with urql's document cache (mounted queries):
#   session_viewerQuery: asked again: list of Note
#   (1 other query holds none of its types: never asked again)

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
