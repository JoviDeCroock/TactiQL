import { startQuery, type Todo } from '../graphql';

const options = {
  defaults: { limit: 1 },
  getDefaults: (): { limit: number } => options.defaults,
  render: (todo: Todo) => todo.text,
};

export function List() {
  const { limit } = options.getDefaults();
  const todos = startQuery().todos({ limit });
  return todos.map((todo) => options.render(todo));
}
