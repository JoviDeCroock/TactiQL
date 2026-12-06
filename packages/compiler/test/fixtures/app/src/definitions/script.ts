import { connect, type Client } from '../graphql';
import { todo, viewer } from './queries';

export async function main(client: Client) {
  const api = connect(client);
  await api.preload(todo, 'a');
  const one = await api.fetch(todo, 'a');
  const stop = api.watch(viewer, (state) => console.log(state.data?.me?.name, state.loading));
  stop();
  let after = 0;
  const texts: string[] = [];
  for (;;) {
    const page = await api.query((query) => query.todos({ limit: 2, offset: after }).map((t) => t.text));
    texts.push(...page);
    if (page.length < 2) break;
    after += 2;
  }
  const added = await api.mutation.addTodo({ text: 'x' });
  for await (const event of api.subscription.todoAdded({ authorId: '1' })) {
    console.log(event.text);
    break;
  }
  return [one?.done, texts, added.id];
}
