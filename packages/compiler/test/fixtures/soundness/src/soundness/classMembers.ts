import { startQuery, type Todo } from '../graphql';

// Class members of every spelling, called with data: each selects what it reads (F08).
class TextField {
  render = (todo: Todo) => todo.text;
}
class DoneField {
  render = (todo: Todo) => todo.done;
}
export function ArrowFields() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return [new TextField().render(todo), new DoneField().render(todo)];
}

class TitleFormat {
  static title = (todo: Todo) => todo.text;
}
export function StaticArrow() {
  return TitleFormat.title(startQuery().todos({ limit: 1 })[0]!);
}

class PrivateCard {
  #title(todo: Todo) {
    return todo.text;
  }
  render(todo: Todo) {
    return this.#title(todo);
  }
}
export function PrivateMethod() {
  return new PrivateCard().render(startQuery().todos({ limit: 1 })[0]!);
}

const renderRow = Symbol('renderRow');
class SymbolRow {
  [renderRow](todo: Todo) {
    return todo.done;
  }
}
export function SymbolMethod() {
  return new SymbolRow()[renderRow](startQuery().todos({ limit: 1 })[0]!);
}
