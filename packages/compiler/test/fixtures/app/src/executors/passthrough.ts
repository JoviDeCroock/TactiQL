import type { $Mutation, $Subscription } from '../graphql';

export function save(mutation: $Mutation, input: { text: string; done?: boolean }) {
  return mutation.addTodo(input);
}

export function saveAndCount(mutation: $Mutation, input: { text: string }, first: number) {
  return mutation.addTodo(input).then((todo) => todo.comments({ first }).length);
}

export function follow(subscription: $Subscription, filter: { authorId?: string } | undefined) {
  return subscription.todoAdded(filter);
}

export function maybeDone(mutation: $Mutation, text: string, done: boolean | undefined) {
  return mutation.addTodo({ text, done });
}
