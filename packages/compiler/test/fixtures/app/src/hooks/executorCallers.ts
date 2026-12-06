import { useActions, useAddTodo, useLatest } from '../soundness/executorHooks';

// Callers in another module: their reads are merged into the hook's operations too.
export async function Elsewhere(id: string) {
  const add = useAddTodo();
  const { update } = useActions();
  const added = await add('z');
  return [useLatest(id)?.author?.name, added.done, (await update(added.id))?.text];
}
