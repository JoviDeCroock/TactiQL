import { data, destructured, firstRow, loading, queries, rows, same } from './aliases';

export function read() {
  if (loading.value) return null;
  return [
    data.value?.text,
    destructured.value?.done,
    same.data.value?.note(),
    queries.current.data.value?.author?.name,
    rows.value.map((row) => row.author?.name),
    firstRow.value?.todo.tags,
  ];
}
