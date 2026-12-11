import { current } from './queries';

// A class field holding the live query: out of sight.
export class Store {
  todo = current;
  get text() {
    return this.todo.data.value?.done;
  }
}

// A class field holding its data signal: out of sight too.
export class DataStore {
  data = current.data;
  get note() {
    return this.data.value?.note;
  }
}
