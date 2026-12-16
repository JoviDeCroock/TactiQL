import { createEntityAdapter, type EntityState } from 'entity-adapter';
import type { Todo } from '../graphql';

const adapter = createEntityAdapter<Todo>();

// A row an adapter's method puts into the state it is handed: said there, naming the state, which holds it.
export function added(state: EntityState<Todo>, action: { payload: Todo }) {
  adapter.addOne(state, action.payload);
}
