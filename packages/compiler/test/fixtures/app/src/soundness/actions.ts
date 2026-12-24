import { startMutation, startQuery, useAction, type Todo } from '../graphql';

// The action reads `done` of the todo `run` is called with: each form below hands `run`
// on differently, and every one selects `done` where `run` is called with the todo.
const second = () => startQuery().todos({ limit: 2 })[1]!;

// The tuple kept whole and indexed.
export async function Indexed() {
  const mutation = startMutation();
  const action = useAction((todo: Todo) => mutation.deleteTodo({ id: todo.done ? todo.id : '' }, { refetch: false }));
  return action[0](second());
}

// The tuple destructured later.
export async function Later() {
  const mutation = startMutation();
  const action = useAction((todo: Todo) => mutation.deleteTodo({ id: todo.done ? todo.id : '' }, { refetch: false }));
  const [remove] = action;
  return remove(second());
}

// A hook of the project returning run in an object, alone, as a tuple, or the whole tuple.
function useInObject() {
  const mutation = startMutation();
  const [remove, pending] = useAction((todo: Todo) => mutation.deleteTodo({ id: todo.done ? todo.id : '' }, { refetch: false }));
  return { remove, pending };
}
function useAlone() {
  const mutation = startMutation();
  const [remove] = useAction((todo: Todo) => mutation.deleteTodo({ id: todo.done ? todo.id : '' }, { refetch: false }));
  return remove;
}
function useTuple() {
  const mutation = startMutation();
  const [remove, pending] = useAction((todo: Todo) => mutation.deleteTodo({ id: todo.done ? todo.id : '' }, { refetch: false }));
  return [remove, pending] as const;
}
function useWhole() {
  const mutation = startMutation();
  return useAction((todo: Todo) => mutation.deleteTodo({ id: todo.done ? todo.id : '' }, { refetch: false }));
}

export async function InObject() {
  const { remove } = useInObject();
  return remove(second());
}

export async function Alone() {
  const remove = useAlone();
  return remove(second());
}

export async function Tuple() {
  const [remove] = useTuple();
  return remove(second());
}

export async function Whole() {
  const [remove] = useWhole();
  return remove(second());
}

// Handed on from there, as run destructured in place is.
const call = (run: (todo: Todo) => Promise<unknown>, todo: Todo) => run(todo);
export async function HandedOn() {
  const remove = useAlone();
  return call(remove, second());
}

// Two functions of one module naming their action the same: each owns its fragment.
export async function Renamed() {
  const mutation = startMutation();
  const [rename] = useAction((todo: Todo) => mutation.updateTodo({ input: { id: todo.id, text: todo.text } }));
  return (await rename(second()))?.id ?? null;
}

export async function RenamedToo() {
  const mutation = startMutation();
  const [rename] = useAction((todo: Todo) => mutation.updateTodo({ input: { id: todo.id, text: todo.author?.name } }));
  return (await rename(second()))?.id ?? null;
}

// Actions that return the mutation's result directly: what the caller of run reads of it is selected.
export async function ReturnsInline() {
  const mutation = startMutation();
  const [add] = useAction((text: string, done: boolean) => mutation.addTodo({ text, done }));
  return (await add('inline', false))?.text;
}

export async function ReturnsFromBlock() {
  const mutation = startMutation();
  const [add] = useAction((text: string) => {
    return mutation.addTodo({ text });
  });
  return (await add('block'))?.author?.name;
}

export async function ReturnsNamed() {
  const mutation = startMutation();
  const make = (text: string) => mutation.addTodo({ text });
  const [add] = useAction(make);
  return (await add('named'))?.done;
}

// With schema data among the parameters, and a result nobody reads.
export async function ReturnsUnread() {
  const mutation = startMutation();
  const [copy] = useAction((todo: Todo, suffix: string) => mutation.addTodo({ text: todo.text + suffix }));
  await copy(second(), '!');
  return 'sent';
}

export async function ReturnsWithData() {
  const mutation = startMutation();
  const [copy] = useAction((todo: Todo) => mutation.addTodo({ text: todo.text }));
  const copied = await copy(second());
  return copied ? [copied.text, copied.done] : null;
}
