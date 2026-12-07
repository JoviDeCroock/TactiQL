import { getApi } from '../../api';
import { commentsOf, todoById, viewer } from '../../queries';
import { Hydrate, Suspense, use } from '../../react';
import { Comments } from './Comments';
import { TodoCard } from './TodoCard';

async function Author({ id }: { id: string }) {
  const api = getApi();
  const todo = await api.fetch(todoById, id);
  return <i>{todo?.author?.name}</i>;
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const api = getApi();
  const { id } = await params;
  const todo = await api.fetch(todoById, id);
  void api.preload(commentsOf, id);
  if (!todo) return <p>Not found</p>;
  return (
    <Hydrate api={api}>
      <TodoCard todo={todo} />
      <Comments id={id} />
      <Suspense fallback={<p>Loading</p>}>
        <Author id={id} />
      </Suspense>
    </Hydrate>
  );
}

export async function Both({ params }: { params: Promise<{ id: string }> }) {
  const api = getApi();
  const [todo, me] = await Promise.all([api.fetch(todoById, (await params).id), api.fetch(viewer)]);
  return <p>{todo?.text} {me?.name}</p>;
}

export function Used({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <Comments id={id} />;
}
