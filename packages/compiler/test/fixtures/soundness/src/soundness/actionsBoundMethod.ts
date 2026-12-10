import { startQuery, useAction, type Todo } from '../graphql';

// useAction() given a method bound to its own object (QA p6): the method runs, with `this` that object,
// and what it reads of the data, through the class it holds, is selected.
interface Label {
  label(todo: Todo): string;
}
class Title implements Label {
  label(todo: Todo) { return todo.text; }
}
class Status implements Label {
  label(todo: Todo) { return String(todo.done); }
}
class Actions {
  readonly renderer: Label;
  constructor(renderer: Label) {
    this.renderer = renderer;
  }
  async run(todo: Todo) {
    return this.renderer.label(todo);
  }
}
export async function BoundMethod(status: boolean) {
  const todo = startQuery().todo({ id: '1' })!;
  const actions = new Actions(status ? new Status() : new Title());
  const [run] = useAction(actions.run.bind(actions));
  return run(todo);
}
// Bound to nothing: a function of its own is the same function.
async function remove(todo: Todo) {
  return todo.done;
}
export async function BoundFunction() {
  const todo = startQuery().todo({ id: '1' })!;
  const [run] = useAction(remove.bind(null));
  return run(todo);
}
