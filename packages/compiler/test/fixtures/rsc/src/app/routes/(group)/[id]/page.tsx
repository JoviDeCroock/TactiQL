import { getApi } from '../../../../api';
import { todoById } from '../../../../queries';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const todo = await getApi().fetch(todoById, (await params).id);
  return <p>{todo?.done ? 'done' : 'open'}</p>;
}
