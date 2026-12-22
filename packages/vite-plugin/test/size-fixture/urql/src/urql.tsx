// The same as query and mutation, written with urql alone: the baseline every budget is on top of.
import { createRoot } from 'react-dom/client';
import { Client, cacheExchange, fetchExchange, gql } from '@urql/core';
import { Provider, useMutation, useQuery } from 'urql';

const client = new Client({ url: '/graphql', exchanges: [cacheExchange, fetchExchange] });
const TodoQuery = gql`query Todo($id: ID!) { todo(id: $id) { id status } }`;
const Toggle = gql`mutation Toggle($id: ID!) { toggleTodo(id: $id) { id status } }`;

function Todo({ id }: { id: string }) {
  const [{ data }] = useQuery({ query: TodoQuery, variables: { id } });
  const [, toggle] = useMutation(Toggle);
  return <button onClick={() => toggle({ id })}>{data?.todo?.status}</button>;
}

createRoot(document.body).render(<Provider value={client}><Todo id="1" /></Provider>);
