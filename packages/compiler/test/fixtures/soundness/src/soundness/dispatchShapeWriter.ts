import type { Todo } from '../graphql';
import type { ShapeKind } from './dispatchShapeKind';

// Writes `paintShape`, but is a ShapePainter only as dispatchShapeKind.ts says (neither module is imported by the caller).
export class ShapeWriter {
  declare kind: ShapeKind;
  paintShape(todo: Todo): unknown {
    return todo.tags;
  }
}
