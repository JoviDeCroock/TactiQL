import { startQuery, type Todo } from '../graphql';
import { protoAuthor } from './prototypeDefs';

// What is put there is not followed: one error naming the statement (see prototypeWriteAdvice.ts).
export class ProtoPlain {
  render(todo: Todo): unknown {
    return todo.text;
  }
}

export function UnknownPrototype(proto: object) {
  const r = new ProtoPlain();
  Object.setPrototypeOf(r, proto);
  return r.render(startQuery().todos({ limit: 1 })[0]!);
}

export function Getter() {
  const r = new ProtoPlain();
  Object.defineProperty(r, 'render', { get: () => protoAuthor });
  return r.render(startQuery().todos({ limit: 2 })[0]!);
}
