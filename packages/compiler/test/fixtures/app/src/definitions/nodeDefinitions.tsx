import { defineQuery, startQuery } from '../graphql';

/** Two definitions of node(id) whose readers read different things: two queries, not one written twice (TACTIQL1094). */
export const todoNode = defineQuery((query, id: string) => query.node({ id }));
export const userNode = defineQuery((query, id: string) => query.node({ id }));

export function TodoCard({ id }: { id: string }) {
  const node = startQuery(todoNode, id);
  return node?.__typename === 'Todo' ? node.text : null;
}

export function UserCard({ id }: { id: string }) {
  const node = startQuery(userNode, id);
  return node?.__typename === 'User' ? node.name : null;
}

/** Narrowed in the definition to another type: another query. */
export const userOnly = defineQuery((query, id: string) => {
  const node = query.node({ id });
  return node?.__typename === 'User' ? node : null;
});

/** Read for no more than what todoNode's readers read: one query written twice, still reported. */
export const sameNode = defineQuery((query, id: string) => query.node({ id }));

export function OtherTodoCard({ id }: { id: string }) {
  const node = startQuery(sameNode, id);
  return node?.__typename === 'Todo' ? node.text : null;
}
