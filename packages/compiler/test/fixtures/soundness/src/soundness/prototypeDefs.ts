import type { Todo } from '../graphql';

// Classes and functions whose methods the project replaces or whose prototypes it sets (prototypeWrites.ts).
export class ProtoBase {
  render(todo: Todo): unknown {
    return todo.text;
  }
}
export class ProtoDerived extends ProtoBase {
  override render(todo: Todo): unknown {
    return todo.done;
  }
}
export const protoObject = {
  render(todo: Todo): unknown {
    return todo.id;
  },
};
export function protoAuthor(todo: Todo): unknown {
  return todo.author;
}
export class ProtoCard {
  render(todo: Todo): unknown {
    return todo.text;
  }
}
export class ProtoShared {
  render(todo: Todo): unknown {
    return todo.text;
  }
}
