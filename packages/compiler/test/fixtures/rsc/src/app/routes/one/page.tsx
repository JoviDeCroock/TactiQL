import { getApi } from '../../../api';
import { todoById } from '../../../queries';

/** Every Next.js route is a page.tsx, and its component is often named Page. */
export default async function Page() {
  const todo = await getApi().fetch(todoById, '1');
  return <p>{todo?.text}</p>;
}
