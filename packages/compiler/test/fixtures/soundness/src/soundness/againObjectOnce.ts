import { startQuery, type Todo } from '../graphql';

/** The object is a getter's (QA12 #9): the compiled call reads it once, as the source does, for its key and for the read. */
export function useRead(holder: { todo: Todo }) {
  return startQuery(holder.todo).text;
}

/** With options after it: each evaluated once, the object first. */
export function useReadWith(holder: { todo: Todo }, order: string[]) {
  return startQuery(holder.todo, (order.push('options'), { requestPolicy: 'network-only' })).text;
}
