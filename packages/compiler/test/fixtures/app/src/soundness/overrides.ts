import { startQuery, type Todo } from '../graphql';
import { Cell, renderCell } from './overridesBase';

// A method called with schema data runs the method of whatever the receiver is: what
// every class or object of the project it may be reads is selected, an override in a
// subclass (here or in another module), a class or object implementing an interface,
// each implementation of an abstract method.
class Base {
  render(todo: Todo): unknown {
    return todo.text;
  }
}
class Derived extends Base {
  override render(todo: Todo) {
    return todo.author?.name;
  }
}
function show(base: Base, todo: Todo) {
  return base.render(todo);
}

interface Renderer {
  render(todo: Todo): unknown;
}
class DoneRenderer implements Renderer {
  render(todo: Todo) {
    return todo.done;
  }
}
const idRenderer: Renderer = { render: (todo) => todo.id };
function pickRenderer(done: boolean): Renderer {
  return done ? new DoneRenderer() : idRenderer;
}

abstract class Shape {
  abstract draw(todo: Todo): unknown;
  describe(todo: Todo) {
    return this.draw(todo);
  }
}
class Circle extends Shape {
  draw(todo: Todo) {
    return todo.text;
  }
}
class Square extends Shape {
  draw(todo: Todo) {
    return todo.author?.id;
  }
}

class AuthorCell extends Cell {
  override render(todo: Todo) {
    return todo.author?.name;
  }
}

export function Overridden(derived: boolean) {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return show(derived ? new Derived() : new Base(), todo);
}

// Exported, so a caller out of sight may pass any `Base`: what each class of the project reads.
export function AnyBase(base: Base) {
  return base.render(startQuery().todos({ limit: 2 })[0]!);
}

export function Interface(done: boolean) {
  return pickRenderer(done).render(startQuery().todos({ limit: 3 })[0]!);
}

export function Abstract(square: boolean) {
  const shape: Shape = square ? new Square() : new Circle();
  return shape.describe(startQuery().todos({ limit: 4 })[0]!);
}

export function Imported(author: boolean) {
  return renderCell(author ? new AuthorCell() : new Cell(), startQuery().todos({ limit: 5 })[0]!);
}
