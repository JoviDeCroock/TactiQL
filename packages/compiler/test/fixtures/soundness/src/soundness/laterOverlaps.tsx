import { Later, startPages, startQuery, type SearchResult, type Todo } from '../graphql';
import { Immediate } from './laterOverlapsReader';

// What a <Later> defers when its fields are also read elsewhere: in another module, under the opposite condition, with
// other arguments, in a union, a <Later> inside another, a feed's rows (QA13). Each renders with the first part as the source does.
function Title({ todo }: { todo: Todo }) {
  return <b>{todo.text}</b>;
}

export function OtherModule() {
  const todo = startQuery().todo({ id: '1' })!;
  return <><Immediate todo={todo} /><Later pending="pending"><Title todo={todo} /></Later></>;
}

export function OppositeGuard({ defer }: { defer: boolean }) {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{!defer && <Immediate todo={todo} />}{defer && <Later pending="pending"><Title todo={todo} /></Later>}</>;
}

function FewComments({ todo }: { todo: Todo }) {
  return <b>{todo.comments({ first: 1 })[0]?.body}</b>;
}

export function DifferentArguments() {
  const todo = startQuery().todo({ id: '1' })!;
  return <><b>{todo.comments({ first: 2 })[0]?.body}</b><Later pending="pending"><FewComments todo={todo} /></Later></>;
}

export function Nested() {
  const todo = startQuery().todo({ id: '1' })!;
  return <Later pending="outer"><Title todo={todo} /><Later pending="inner"><Title todo={todo} /></Later></Later>;
}

function Result({ item }: { item: SearchResult }) {
  return <b>{item.__typename === 'Todo' ? item.text : item.name}</b>;
}

export function MixedUnion() {
  const results = startQuery().search({ text: 'a' });
  return <>{results.map((item) => item.__typename === 'Todo' && <b>{item.text}</b>)}<Later pending="pending">{results.map((item) => <Result item={item} />)}</Later></>;
}

function FeedRow({ todo }: { todo: Todo }) {
  return <>{todo.text}<Later pending="pending"><Title todo={todo} /></Later></>;
}

export function FeedOverlap() {
  const viewer = startQuery().viewer!;
  const feed = startPages(
    viewer,
    (user, after: string | null = null) => user.todoPages({ first: 2, after }),
    (page) => page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null,
  );
  return <>{feed.pages.flatMap((page) => page.edges).map(({ node }) => <FeedRow todo={node} />)}</>;
}
