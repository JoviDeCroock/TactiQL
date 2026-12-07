import { current } from './queries';

// A class field holding the live query: out of sight.
export class Store {
  todo = current;
  get text() {
    return this.todo.data.value?.done;
  }
}
