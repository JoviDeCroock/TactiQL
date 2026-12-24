# REST

A REST API and no GraphQL server. The browser runs each query itself, against resolvers that
call the REST endpoints. The fields a component reads decide which endpoints are called.

## Watch the calls

Run these commands from the repository root. You can skip the first two if you’ve
already installed and built TactiQL.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm --filter tactiql-example-rest dev
```

Open the URL Vite prints. The dev server also serves the REST API and prints each call in
the terminal. The list of titles makes one:

```text
GET /api/posts?limit=10 200
```

Click “The first bug”. The details read the author and the comments, so they call those endpoints too:

```text
GET /api/posts/3 200
GET /api/users/grace 200
GET /api/posts/3/comments 200
```

Now show the author in each row. Edit [`src/PostRow.tsx`](src/PostRow.tsx#L6) and save.

```diff
-      <button onClick={() => onOpen(post.id)}>{post.title}</button>
+      <button onClick={() => onOpen(post.id)}>{post.title} by {post.author.name}</button>
```

Reload the page. The list now calls `/api/users/ada` and `/api/users/grace` as well, each once,
though Ada wrote two of the posts. Delete `by {post.author.name}` and the calls are gone.

Rename a post, and you see a `PATCH` followed by the calls of the two queries that show its title.

## Read these first

1. [`src/client.ts`](src/client.ts#L13-L18): urql's client with `executeExchange` in the place of
   `fetchExchange`. It takes the schema, the resolvers and a `Rest` for each operation.
2. [`src/resolvers.ts`](src/resolvers.ts#L34-L39): `author` and `comments` are functions, so they
   run only when a query selects them. The `Rest` class above them asks for each path once
   per operation. The functions of [`rootValue`](src/resolvers.ts#L41-L59) turn arguments into
   paths, query strings and a `PATCH`.
3. [`src/PostDetails.tsx`](src/PostDetails.tsx) and [`src/App.tsx`](src/App.tsx): the components,
   which look the same as on a GraphQL server.
4. [`server/rest.ts`](server/rest.ts): the REST API. It knows nothing about GraphQL.

The compiler wrote this query for the list:

<!-- $ tactiql print src/App.tsx -->
```graphql
# App_PostsQuery (query) in src/App.tsx
# id: 6787ec200a14af90ebce518035fb1e6c8accd3738aa720dbfd61c58cfecf9d64
# typenames: Post
# includes PostRow_post from src/PostRow.tsx (PostRow)
query App_PostsQuery {
  posts_40b2a072: posts(limit: 10) {
    __typename
    id
    ...PostRow_post
  }
}

fragment PostRow_post on Post {
  __typename
  id
  title
}
# why each field: pnpm exec tactiql print App_PostsQuery --json --fields
```

To use an API of your own, write its types in [`schema.graphql`](schema.graphql), run
`tactiql codegen` and change the resolvers. The guide says
[what this costs and when to move the resolvers to a server](../../docs/guide/setup.md#a-rest-api-without-a-graphql-server).

## Run its tests

```sh
pnpm --filter tactiql-example-rest check      # tactiql check
pnpm --filter tactiql-example-rest test       # the app, its resolvers and the REST handler
```

[`test/App.test.tsx`](test/App.test.tsx) gives the client a `fetch` that calls the REST handler
and lists what reached it: for the titles, for an opened post, for a rename, and for an API
that is down until Retry.
