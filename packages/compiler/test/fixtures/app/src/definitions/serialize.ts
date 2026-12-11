import { connect, type Client } from '../graphql';
import { todo } from './queries';

export async function handler(client: Client): Promise<Response> {
  const api = connect(client);
  const all = await api.query((query) => query.todos({ limit: 5 }));
  console.log(all);
  const read = await api.query((query) => query.todos({ limit: 6 }));
  console.log(read, read.map((item) => item.text));
  const one = await api.fetch(todo, 'x');
  return Response.json({ todo: one });
}

export async function report(client: Client): Promise<string> {
  return JSON.stringify(await connect(client).fetch(todo, 'y'));
}

export async function logged(client: Client): Promise<void> {
  console.log(await connect(client).fetch(todo, 'z'));
}
