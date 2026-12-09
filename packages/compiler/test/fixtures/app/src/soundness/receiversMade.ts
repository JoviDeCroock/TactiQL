import type { Todo } from '../graphql';

// Classes, and the instances other modules make of them: each is a `DoneRenderer` where it runs.
export class Renderer {
  render(todo: Todo): unknown {
    return todo.text;
  }
}
export class DoneRenderer extends Renderer {
  override render(todo: Todo): unknown {
    return todo.done;
  }
}
export function makeRenderer(): Renderer {
  return new DoneRenderer();
}
export const renderer: Renderer = new DoneRenderer();
export class Renderers {
  static create(): Renderer {
    return new DoneRenderer();
  }
  get current(): Renderer {
    return new DoneRenderer();
  }
}
export let current: Renderer = new Renderer();
export function setCurrent(next: Renderer) {
  current = next;
}
export function anonymous(): Renderer {
  return new (class extends Renderer {
    override render(todo: Todo): unknown {
      return todo.done;
    }
  })();
}
export function id<T>(value: T): T {
  return value;
}

// An interface a class implements, and a subclass of that class.
export interface Shape {
  area(todo: Todo): unknown;
}
export class Square implements Shape {
  area(todo: Todo): unknown {
    return todo.text;
  }
}
export class BigSquare extends Square {
  override area(todo: Todo): unknown {
    return todo.done;
  }
}
