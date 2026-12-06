import { startSubscription, type Todo } from './graphql';
import { TodoItem } from './TodoItem';

function appendTodo(all: readonly Todo[] | undefined, todo: Todo): readonly Todo[] {
  return [...(all ?? []), todo];
}

export function Feed(props: { authorId: string; paused: boolean }) {
  const subscription = startSubscription();
  const latest = subscription.todoAdded({ authorId: props.authorId });
  const texts = subscription.todoAdded({ authorId: props.authorId }, (all: string[] = [], todo) => [...all, todo.text]);
  const todos = subscription.todoAdded({}, appendTodo);
  const ticks = subscription.tick({ pause: props.paused });
  return (
    <div>
      {latest && <TodoItem todo={latest} />}
      {texts?.join(', ')}
      {todos?.map((todo) => todo.done)}
      {ticks}
    </div>
  );
}
