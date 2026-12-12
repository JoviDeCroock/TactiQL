import { startQuery, useAction, type Todo } from '../graphql';

// A binding that changes what the function is called with: arguments bound too, or a method bound
// to another object. Each is TACTIQL1007 naming the binding, with a function written out as the fix
// (actionsBoundMethodAdvice.ts).
class Actions {
  readonly prefix: string;
  constructor(prefix: string) {
    this.prefix = prefix;
  }
  async run(tag: string, todo: Todo) {
    return `${this.prefix}${tag}${todo.text}`;
  }
}
export async function WithArguments() {
  const todo = startQuery().todo({ id: '1' })!;
  const actions = new Actions('> ');
  const [run] = useAction(actions.run.bind(actions, 'urgent'));
  return run(todo);
}
export async function OtherObject() {
  const todo = startQuery().todo({ id: '1' })!;
  const actions = new Actions('> ');
  const other = new Actions('* ');
  const [run] = useAction(actions.run.bind(other));
  return run('urgent', todo);
}
// A function a library call returns: which one runs cannot be told.
declare function makeAction(): (todo: Todo) => Promise<string>;
export async function Made() {
  const todo = startQuery().todo({ id: '1' })!;
  const [run] = useAction(makeAction());
  return run(todo);
}
