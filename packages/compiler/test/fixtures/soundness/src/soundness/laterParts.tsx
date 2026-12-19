import { Later, startPages, startQuery, type SearchResult, type Todo } from '../graphql';

// <Later>: one response in parts. The parent renders with the first part, <Later>'s children when their part came.
function Comments({ todo }: { todo: Todo }) {
  return <ul>{todo.comments({ first: 2 }).map((comment) => <li>{comment.body}</li>)}</ul>;
}

function Details({ todo }: { todo: Todo }) {
  return <p>{todo.text} {todo.done ? 'done' : 'open'}</p>;
}

/** text is read outside <Later> too: it comes with the first part, done with the part. */
export function ReadOutside({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  if (!todo) return null;
  return <article><h1>{todo.text}</h1><Later pending="…"><Details todo={todo} /></Later></article>;
}

/** Two sites, each its own part. */
export function TwoSites({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  if (!todo) return null;
  return <article><h1>{todo.text}</h1><Later pending="…"><Details todo={todo} /><Comments todo={todo} /></Later></article>;
}

/** A row with <Later>: one part per row. */
function Row({ todo }: { todo: Todo }) {
  return <li>{todo.text}<Later pending="…"><Comments todo={todo} /></Later></li>;
}
export function InRows() {
  return <ul>{startQuery().todos({ limit: 2 }).map((todo) => <Row todo={todo} />)}</ul>;
}

/** Under a condition: @include, then @defer, on the same spread. */
export function UnderCondition({ id, open }: { id: string; open: boolean }) {
  const todo = startQuery().todo({ id });
  if (!todo) return null;
  return <article><h1>{todo.text}</h1>{open && <Later pending="…"><Comments todo={todo} /></Later>}</article>;
}

function Avatar({ todo }: { todo: Todo }) {
  return <img src={todo.author!.avatar({ size: 2 }) ?? undefined} />;
}

/** The first part has the author (its name); the part brings its avatar: the author alone does not say the part came. */
export function Overlapping({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  if (!todo) return null;
  return <article><h1>{todo.author!.name}</h1><Later pending="…"><Avatar todo={todo} /></Later></article>;
}

function Done({ todo, open }: { todo: Todo; open: boolean }) {
  return <p>{todo.text}{open && (todo.done ? 'done' : 'open')}</p>;
}

/** The part brings `done` only when `open` (QA10 #3): no path tells, so the whole response is waited for. */
export function GuardedInside({ id, open }: { id: string; open: boolean }) {
  const todo = startQuery().todo({ id });
  if (!todo) return null;
  return <article><h1>{todo.text}</h1><Later pending="…"><Done todo={todo} open={open} /></Later></article>;
}

function Title({ todo }: { todo: Todo }) {
  return <h2>{todo.text}</h2>;
}

/** What `pending` renders shows while the part is on its way (QA10 #7): it comes with the first part. */
export function PendingReads({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  if (!todo) return null;
  return <Later pending={<Title todo={todo} />}><Comments todo={todo} /></Later>;
}

/** One branch defers Details, the other renders it at once (QA10 #1): the part is not empty. */
export function EitherBranch({ id, open }: { id: string; open: boolean }) {
  const todo = startQuery().todo({ id });
  if (!todo) return null;
  return open ? <Later pending="…"><Details todo={todo} /></Later> : <Details todo={todo} />;
}

function Found({ item }: { item: SearchResult }) {
  return item.__typename === 'Todo' ? <b>{item.text}</b> : <b>{item.name}</b>;
}

/** Objects of a union in a part (QA10 #2): the keys of each member come with the first part. */
export function UnionPart() {
  const items = startQuery().search({ text: 'a' });
  return <Later pending="…">{items.map((item) => <Found item={item} />)}</Later>;
}

/** A feed whose rows each have a part: every page's request carries the @defer (step 2). */
export function FeedRows() {
  const feed = startPages(
    (query, after: string | null = null) => query.todoPages({ first: 2, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  return <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <li>{edge.node.text}<Later pending="…"><Comments todo={edge.node} /></Later></li>)}</ul>;
}

/** A feed whose page one comes with the viewer: the row's part in the viewer's query and in the pages operation. */
export function NestedFeed() {
  const viewer = startQuery().viewer;
  if (!viewer) return null;
  const feed = startPages(
    viewer,
    (user, after: string | null = null) => user.todoPages({ first: 2, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  return <section>{viewer.name}{feed.pages.flatMap((page) => page.edges).map((edge) => <Row todo={edge.node} />)}</section>;
}
