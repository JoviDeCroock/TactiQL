import { startQuery, type Todo } from '../graphql';

// What TACTIQL1055 says for xprotoUnknownReader.ts: declare the method in a class and make an instance of it.
class Base {
  render(todo: Todo): unknown {
    return todo.text;
  }
}
class Done extends Base {
  override render(todo: Todo) {
    return todo.done;
  }
}
const shared: Base = new Done();
export function Unknown() {
  return shared.render(startQuery().todos({ limit: 1 })[0]!);
}
