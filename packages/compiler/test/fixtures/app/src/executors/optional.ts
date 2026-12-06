import { type $Mutation } from '../graphql';

export function Optional(mutation: $Mutation | undefined, holder: { mutation?: $Mutation } | undefined, next: () => string) {
  return [
    mutation?.addTodo({ text: next() }),
    mutation?.['addTodo']({ text: next() }),
    holder?.mutation?.clearCompleted(),
    holder?.mutation!.addTodo({ text: next() }),
  ];
}

export function Present(mutation: $Mutation, next: () => string) {
  return [mutation.addTodo?.({ text: next() }), mutation['addTodo']({ text: next() })];
}
