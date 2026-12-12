import { startMutation, useAction } from '../graphql';

// An action that returns a member of its mutation's result (AN's audit): what the caller reads of it is selected under that
// member. A mutation's call is a promise: `mutation.addTodo(...).author` is TACTIQL1350 (actionMembersRefused.ts), the member
// is taken after `await` or in `.then`.
function useAddDone() {
  const mutation = startMutation();
  return useAction(async (text: string) => (await mutation.addTodo({ text, done: true })).author);
}
function useAdd() {
  const mutation = startMutation();
  return useAction((text: string) => mutation.addTodo({ text }));
}

export async function Member() {
  const [run] = useAddDone();
  const made = await run('x');
  return made?.name;
}

// Either hook's action: the todo itself, or its author.
export async function Narrowed(flag: boolean) {
  const [a] = useAdd();
  const [b] = useAddDone();
  const made = await (flag ? a : b)('x');
  return made && ('text' in made ? made.text : made.name);
}

// A member taken in `.then`.
export async function Then() {
  const mutation = startMutation();
  const [run] = useAction((text: string) => mutation.addTodo({ text }).then((todo) => todo.author));
  const made = await run('t');
  return made?.name;
}

// An item of a list the mutation returns.
export async function ListItem() {
  const mutation = startMutation();
  const [run] = useAction(async (texts: string[]) => (await mutation.addTodos({ texts }))[0]);
  const made = await run(['one']);
  return made?.text;
}

// A member through ?. of a nullable result.
export async function Optional() {
  const mutation = startMutation();
  const [run] = useAction(async (id: string) => (await mutation.updateTodo({ input: { id, text: 'z' } }))?.author);
  const made = await run('1');
  return made?.name ?? 'none';
}

// The member destructured in the action, and what the caller reads destructured.
export async function Destructured() {
  const mutation = startMutation();
  const [run] = useAction(async (text: string) => {
    const { author } = await mutation.addTodo({ text });
    return author;
  });
  const made = await run('d');
  if (!made) return undefined;
  const { name } = made;
  return name;
}

// The member returned inside an object.
export async function InObject() {
  const mutation = startMutation();
  const [run] = useAction(async (text: string) => ({ who: (await mutation.addTodo({ text })).author, sent: text }));
  const made = await run('o');
  return [made?.who?.name, made?.sent];
}

// A member of a member: the author's first page of todos.
export async function Deeper() {
  const mutation = startMutation();
  const [run] = useAction(async (text: string) => (await mutation.addTodo({ text })).author?.todoPages({ first: 1 }));
  const made = await run('p');
  return made?.edges.length;
}
