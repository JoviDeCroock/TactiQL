import { startQuery, type Todo } from '../graphql';

// A class-typed parameter selects what every class of that shape reads, except one only test
// files make (testOnlyRenderers.spec.ts): no other module can be handed one.
export class OnlyRenderer {
  renderOnly(todo: Todo): unknown {
    return todo.text;
  }
}
export class DoneOnlyRenderer extends OnlyRenderer {
  override renderOnly(todo: Todo): unknown {
    return todo.done;
  }
}
function showOnly(renderer: OnlyRenderer, todo: Todo) {
  return renderer.renderOnly(todo);
}
export function TestOnly(done: boolean) {
  const renderer = done ? new DoneOnlyRenderer() : new OnlyRenderer();
  return startQuery().todos({ limit: 1 }).map((todo) => showOnly(renderer, todo));
}
