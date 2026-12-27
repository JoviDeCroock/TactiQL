import { defineQuery, startPages, startQuery } from '../graphql';

// What a page function or a definition returns, made of its query in a local rather than handed on.

export function JoinedPages(size: number) {
  const feed = startPages(
    (query, offset = 0) => {
      const out: { text: string; author: string | undefined }[] = [];
      for (const todo of query.todos({ limit: size, offset })) out.push({ text: todo.text, author: todo.author?.name });
      return out;
    },
    (page, offset) => (page.length === size ? offset + size : undefined),
  );
  return feed.pages.flatMap((page) => page.map((row) => `${row.text} ${row.author}`));
}

export function MappedPages(size: number) {
  const feed = startPages(
    (query, offset = 0) => query.todos({ limit: size, offset }).map((todo) => todo.done),
    (page, offset) => (page.length === size ? offset + size : undefined),
  );
  return feed.pages.flat();
}

const joinedTexts = defineQuery((query, size: number) => {
  let out = '';
  for (const todo of query.todos({ limit: size })) out += `${todo.text};`;
  return out;
});
export function JoinedDefinition(size: number) {
  return startQuery(joinedTexts, size);
}
