import { startQuery, useAction, type Todo } from '../graphql';

// What TACTIQL1007 says to write for each binding in actionsBoundMethodErrors.ts.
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
  const [run] = useAction((todo: Todo) => actions.run('urgent', todo));
  return run(todo);
}
export async function OtherObject() {
  const todo = startQuery().todo({ id: '1' })!;
  const other = new Actions('* ');
  const [run] = useAction((tag: string, todo: Todo) => other.run(tag, todo));
  return run('urgent', todo);
}
function makeAction() {
  return async (todo: Todo) => todo.text;
}
export async function Made() {
  const todo = startQuery().todo({ id: '1' })!;
  const action = makeAction();
  const [run] = useAction((todo: Todo) => action(todo));
  return run(todo);
}
