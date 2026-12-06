import { startMutation } from '../graphql';

export async function guardedResult(p: { opts?: { size: number } }) {
  const mutation = startMutation();
  const added = await mutation.addTodo({ text: 'x' });
  return p.opts ? added.author?.avatar({ size: p.opts.size }) : undefined;
}
