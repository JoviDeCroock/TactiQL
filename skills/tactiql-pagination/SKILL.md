---
name: tactiql-pagination
description: Build a load-more or infinite list in a TactiQL app, handle page errors, or keep a filtered feed consistent after a mutation.
---

# Load another page

Read the field signature and pagination metadata in the app's schema. For a screen that appends results, keep pages in the feed returned by the generated `startPages`. Keep the page number as an ordinary query argument for a screen that replaces one page with another.

For a cursor connection, the two inline functions describe how to fetch a page and how to continue. With a schema that has `todoPages(first: Int!, after: String): TodoConnection!`:

```tsx
const feed = startPages(
  (query, after: string | null = null) => query.todoPages({ first: 20, after }),
  (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
);
```

Use the field and argument names of the app's own schema. For offsets with no total count, request one extra row, display only the requested count and return the next offset only when the extra row exists. Read filtered inputs in the page callback; when they change, the feed starts from page one.

Render `feed.pages` in order. Disable the load button during `feed.loading`, show `feed.error` with a button calling `feed.retry()`, and render the button only while `feed.hasMore` is true. First load goes to the screen's QueryBoundary. To refresh the pages already visible, call the generated `refetch(feed)`.

For a feed scoped to a parent object or an insert into one filtered list, run `npx --no -- tactiql agents pagination` in the app for the matching signature. Verify a second page, the end of the list and a filter change. A second page failure should leave the first page readable.
