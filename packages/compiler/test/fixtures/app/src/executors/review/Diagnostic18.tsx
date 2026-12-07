import { startMutation, startQuery, temporaryId } from '../../graphql';

export function Diagnostic18(props: { id: string; size: number; abstractType: 'Todo' | 'User'; insertName: 'insert'; removeName: 'remove'; unknown: any; removal: { remove: { __typename: 'Todo'; id: string } }; inserts: { insert: { into: readonly object[]; value: object } } }) {
  const mutation = startMutation();
  const q = startQuery();
  const todos = q.todos({ limit: 10 });
  const object = { id: props.id, done: true };
  const id = props.id;
  const insertion = { into: q.todos({ limit: 10 }), value: { id: temporaryId(), text: 'a' } };
  const typename = props.abstractType;
  const keyless = { __typename: 'SaveTodoPayload' as const };
  return [todos.map(todo => todo.id),
    () => mutation.addTodo({ text: 'a' }, { insert: { into: q.todos({ limit: 10 }), value: { id, author: { id: 'u2', bogus: 1 } } } }), // 18 1129 unknown nested field
  ];
}
