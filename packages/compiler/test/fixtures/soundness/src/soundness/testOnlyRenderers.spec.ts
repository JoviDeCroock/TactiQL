import type { Todo } from '../graphql';
import { OnlyRenderer } from './testOnlyRenderers';

// Only this test file makes one: production documents do not select what it reads.
export class FakeOnlyRenderer extends OnlyRenderer {
  override renderOnly(todo: Todo): unknown {
    return todo.author?.name;
  }
}
export function fakeRender(todo: Todo) {
  return new FakeOnlyRenderer().renderOnly(todo);
}
