import { startMutation, type $Mutation } from './graphql';
import { TodoItem } from './TodoItem';

export function AddTodo(props: { first: number }) {
  const mutation = startMutation();

  async function onSubmit(text: string) {
    const todo = await mutation.addTodo({ text: text.trim(), done: false });
    console.log(todo.id, todo.comments({ first: props.first }).length);
    return <TodoItem todo={todo} />;
  }

  return <form onSubmit={() => onSubmit('new')} />;
}

export function EditTodo({ mutation, input }: { mutation: $Mutation; input: { text: string } }) {
  const save = () => mutation.addTodo(input).then((todo) => todo.text);
  const rename = (id: string) => mutation.updateTodo({ input: { id, text: input.text } });
  const clear = () => mutation.clearCompleted({ refetch: false });
  return [save, rename, clear];
}
