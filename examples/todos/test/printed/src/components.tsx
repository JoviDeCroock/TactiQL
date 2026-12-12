// Components whose printed fixtures (`tactiql print --fixture`) the fixtures test renders as
// printed: custom scalars configured as object types and classes, list props, a callback
// written inline, and a union value handed to children.
import type { ReactNode } from 'react';
import type { Comment, FeedItem, Product, Todo, TodoConnection, User } from './graphql';

// Custom scalars: an object type (with a member that may be missing), a class, a Date, a record.
export function Price({ product }: { product: Product }) {
  const price = product.price({ currency: 'EUR' });
  return <p>{price.amount.toFixed(2)} {price.currency.toUpperCase()}{price.note ?? ''}|{product.prices.map((p) => p.amount).join()}|{String(product.attributes?.color)}</p>;
}
export function MetaLine({ todo }: { todo: Todo }) {
  return <p>{todo.meta?.kind}{todo.meta?.tags.join()}{todo.createdAt.getFullYear()}</p>;
}
export function Links({ user, item }: { user: User; item: FeedItem }) {
  return <p>{user.homepage?.hostname}|{item.__typename === 'Photo' ? item.url.pathname : item.__typename}|{user.joined.toISOString().slice(0, 4)}</p>;
}

// Lists: a list prop with a child, a nullable list, nullable items, a list of lists, a connection's nodes.
export function TodoRow({ todo }: { todo: Todo }) {
  return <li>{todo.text}{todo.author.name}{todo.comments({ first: 1 }).map((c) => <span key={c.id}>{c.body}</span>)}</li>;
}
export function TodoList({ todos }: { todos: readonly Todo[] }) {
  return <ul>{todos.map((todo) => <TodoRow key={todo.id} todo={todo} />)}{todos.length}</ul>;
}
export function MaybeList({ todos }: { todos: Todo[] | null }) {
  return <ul>{todos?.map((todo) => <li key={todo.id}>{todo.done ? 'done' : todo.text}</li>)}</ul>;
}
export function Holes({ todos }: { todos: (Todo | null)[] }) {
  return <ul>{todos.map((todo, index) => <li key={index}>{todo?.text}</li>)}</ul>;
}
export function Grid({ rows }: { rows: readonly (readonly Todo[])[] }) {
  return <table><tbody>{rows.map((row, index) => <tr key={index}>{row.map((todo) => <td key={todo.id}>{todo.text}</td>)}</tr>)}</tbody></table>;
}
export function Nodes({ nodes }: { nodes: TodoConnection['nodes'] }) {
  return <ul>{nodes?.map((todo, index) => <li key={index}>{todo?.text}{todo?.assignee?.email}</li>)}</ul>;
}

// A callback written inline in the component: what it reads is part of `todos`.
function Selectable({ todo, onSelect }: { todo: Todo; onSelect: (todo: Todo) => ReactNode }) {
  return <li>{todo.text}{onSelect(todo)}</li>;
}
export function SelectList({ todos }: { todos: Todo[] }) {
  return <ul>{todos.map((todo) => <Selectable key={todo.id} todo={todo} onSelect={(x) => x.author.joined.getFullYear()} />)}</ul>;
}

// A union narrowed to types whose fields children read: printed as the first, Todo.
function Card({ todo }: { todo: Todo }) {
  return <b>{todo.text}{todo.comments({ first: 2 }).map((c) => c.body)}</b>;
}
function Quote({ comment }: { comment: Comment }) {
  return <q>{comment.body}{comment.postedAt?.getTime()}</q>;
}
export function Feed({ item }: { item: FeedItem }) {
  return item.__typename === 'Todo' ? <Card todo={item} /> : item.__typename === 'Comment' ? <Quote comment={item} /> : <em>{item.caption}{item.url.host}</em>;
}
export function FeedList({ items }: { items: FeedItem[] }) {
  return <ul>{items.map((item, index) => <li key={index}><Feed item={item} /></li>)}</ul>;
}
