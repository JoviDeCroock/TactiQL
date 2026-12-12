import type { Comment, SearchResult, Todo } from '../graphql';

// What `tactiql print --fixture` prints for: list props, a callback written in the
// component, and a union whose first narrowing a child reads.
export function Row({ todo, onPick }: { todo: Todo; onPick: (todo: Todo) => unknown }) {
  return <li>{todo.text}{String(onPick(todo))}</li>;
}
export function Rows({ todos }: { todos: readonly Todo[] }) {
  return <ul>{todos.map((todo) => <Row todo={todo} onPick={(picked) => picked.author?.name} />)}</ul>;
}
export function MaybeRows({ todos }: { todos: (Todo | null)[] | null }) {
  return <ul>{todos?.map((todo) => <li>{todo?.done ? 'done' : 'open'}</li>)}</ul>;
}
export function Grid({ rows }: { rows: Todo[][] }) {
  return <table>{rows.map((row) => <tr>{row.map((todo) => <td>{todo.text}</td>)}</tr>)}</table>;
}
export function Plain(todos: readonly Todo[], extra: { items: readonly Comment[] }) {
  return [todos.map((todo) => todo.text), extra.items.map((comment) => comment.body)];
}
function TodoTitle({ todo }: { todo: Todo }) {
  return <b>{todo.text}</b>;
}
export function Result({ result }: { result: SearchResult }) {
  return result.__typename === 'Todo' ? <TodoTitle todo={result} /> : <i>{result.name}</i>;
}
export function Results({ results }: { results: SearchResult[] }) {
  return <ul>{results.map((result) => <Result result={result} />)}</ul>;
}
