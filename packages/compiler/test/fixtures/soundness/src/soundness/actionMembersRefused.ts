// @ts-nocheck: each member below is read off the promise a mutation's call returns, which TypeScript refuses too (TS2339).
import { startMutation, useAction } from '../graphql';

// AN's audit: the action returns `.author` of the promise; its caller reads `made?.name`.
function useAddDone() {
  const mutation = startMutation();
  return useAction((text: string) => mutation.addTodo({ text, done: true }).author);
}
export async function Member() {
  const [run] = useAddDone();
  const made = await run('x');
  return made?.name;
}

// An item of the list a mutation returns, a member through ?., destructured, inside an object, in a handler.
export async function Neighbours() {
  const mutation = startMutation();
  const [first] = useAction((texts: string[]) => mutation.addTodos({ texts })[0]);
  const [optional] = useAction((id: string) => mutation.updateTodo({ input: { id, text: 'z' } })?.author);
  const [destructured] = useAction((text: string) => {
    const { author, text: written } = mutation.addTodo({ text });
    return [author, written];
  });
  const [boxed] = useAction((text: string) => ({ who: mutation.addTodo({ text }).author }));
  return [await first(['a']), await optional('1'), await destructured('d'), await boxed('o')];
}
export function onClick(text: string) {
  const mutation = startMutation();
  return (mutation.addTodo({ text }) as Promise<unknown> as never as { done: boolean }).done;
}

// Not refused: the promise's own methods.
export async function Then() {
  const mutation = startMutation();
  const [run] = useAction((text: string) => mutation.addTodo({ text }).then((todo) => todo.author).catch(() => null).finally(() => {}));
  return (await run('t'))?.name;
}
