import { startQuery, type Todo } from '../graphql';
import { protoAuthor } from './prototypeDefs';
import { ProtoPlain } from './prototypeWriteErrors';

// What the errors of prototypeWriteErrors.ts advise: a class declaring the method, or the function by its name.
class ProtoDone extends ProtoPlain {
  override render(todo: Todo): unknown {
    return todo.done;
  }
}

export function DeclaredInClass() {
  return new ProtoDone().render(startQuery().todos({ limit: 1 })[0]!);
}

export function CalledByName() {
  return protoAuthor(startQuery().todos({ limit: 2 })[0]!);
}
