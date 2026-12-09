import { connect, defineQuery } from './graphql';
import { client } from './client';

const api = connect(client);

// A definition that returns an object of several fields: what its readers read of each.
export const dashboardQuery = defineQuery((query, id: string) => ({ todo: query.todo({ id }), me: query.viewer }));
export const dashboard = api.live(dashboardQuery, '1');

// Reads the live query itself, not through props: rendering Dashboard renders it.
function Greeting() {
  return <p>{dashboard.data.value?.me?.name}</p>;
}
function Done() {
  return <b>{dashboard.data.value?.todo?.done ? 'done' : 'open'}</b>;
}
export function Dashboard() {
  const data = dashboard.data.value;
  return (
    <section>
      <h1>{data?.todo?.text}</h1>
      <Greeting />
      <Done />
    </section>
  );
}
