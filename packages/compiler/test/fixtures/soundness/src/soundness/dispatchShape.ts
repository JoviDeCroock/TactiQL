import type { Todo } from '../graphql';

// The receiver's type of dispatchShapeCaller.ts: a value of it is any class whose instances have these members.
export class ShapePainter {
  declare kind: 'painter';
  paintShape(todo: Todo): unknown {
    return todo.text;
  }
}
