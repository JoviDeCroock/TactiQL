import { startMutation, type Todo } from '../graphql';

function Comments({ todo, first }: { todo: Todo; first: number }) {
  return <ol>{todo.comments({ first }).map((comment) => <li>{comment.body}</li>)}</ol>;
}

// The fragment's argument becomes a variable of the mutation, sent with the call.
export async function addAndShow(props: { count: number }) {
  const mutation = startMutation();
  const todo = await mutation.addTodo({ text: 'x' });
  return <Comments todo={todo} first={props.count} />;
}
