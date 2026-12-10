import { startPages, startQuery, type Todo, type User } from '../graphql';

/** Either object: the key of the one the expression gives. */
function Coalesced({ primary, secondary }: { primary: Todo | null; secondary: Todo }) {
  const more = startQuery(primary ?? secondary);
  return <span>{more.text}</span>;
}

function Chosen({ open, a, b }: { open: boolean; a: Todo; b: Todo }) {
  const more = startQuery(open ? a : b);
  return <span>{more.text}</span>;
}

function Cast({ todo }: { todo: Todo | null }) {
  const more = startQuery(todo!);
  return <span>{more.text}</span>;
}

function Parenthesized({ todo }: { todo: Todo }) {
  const more = startQuery((todo));
  return <span>{more.text}</span>;
}

/** Later pages of an author's todos, the author one of two. */
function Pages({ owner, fallback }: { owner: User | null; fallback: User }) {
  const feed = startPages(owner ?? fallback, (user, after: string | null = null) => user.todoPages({ first: 2, after }), (page) => page.pageInfo.endCursor);
  return <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <li key={edge.node.id}>{edge.node.text}</li>)}</ul>;
}

export function EitherTodo({ open }: { open: boolean }) {
  const query = startQuery();
  const first = query.todo({ id: '1' });
  const second = query.todo({ id: '2' });
  return second && <div>
    <Coalesced primary={first} secondary={second} />
    <Chosen open={open} a={second} b={second} />
    <Cast todo={first} />
    <Parenthesized todo={second} />
    <Pages owner={first?.author ?? null} fallback={second.author} />
  </div>;
}
