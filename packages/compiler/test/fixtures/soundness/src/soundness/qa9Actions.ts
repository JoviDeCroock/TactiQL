import { startMutation, useAction } from '../graphql';

// The run of either of two hooks' actions: what each one's mutation returns is read.
function useQaAdd() {
  const mutation = startMutation();
  return useAction((text: string) => mutation.addTodo({ text }));
}
function useQaAddDone() {
  const mutation = startMutation();
  return useAction((text: string) => mutation.addTodo({ text, done: true }));
}

export async function EitherHook(flag: boolean) {
  const useIt = flag ? useQaAdd : useQaAddDone;
  const [run] = useIt();
  const made = await run(flag ? 'a' : 'b');
  return made?.text;
}
