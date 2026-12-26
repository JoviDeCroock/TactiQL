'use client';
// A client component given every shape of fetched data as props.
export function Shapes({ todo, todos, grid, search, missing, due, all }) {
  const items = search.map((item) =>
    item.__typename === 'Todo' ? `${item.id}:${item.text}` : `${item.id}:${item.name}`,
  );
  return [
    todo.text,
    todos.map((item) => item.text).join(','),
    grid.map((row) => row.length).join(','),
    items.join(','),
    String(missing),
    due.toISOString(),
    all.length,
  ].join(' | ');
}
