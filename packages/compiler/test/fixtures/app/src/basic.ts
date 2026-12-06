import { startQuery } from './graphql';

export const Component = () => {
  const x = startQuery();
  const todos = x.todos({ limit: 10 });

  const sel = todos.map((x) => x.id);

  return sel;
};
