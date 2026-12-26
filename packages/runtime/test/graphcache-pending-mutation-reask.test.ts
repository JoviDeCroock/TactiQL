/**
 * Upstream reproduction, urql only (no TactiQL): @urql/core 6.0.4 with
 * @urql/exchange-graphcache 9.0.3. Lift the last test as is into an issue.
 *
 * Graphcache takes a mutation without an updater whose result is an object it holds no link to
 * for a create, and invalidates every other object of its type (`writeSelection`: `!count`), so
 * every query that reads one of them misses and is asked again from the network, a list or not.
 * Its count of links (`getRefCount`) counts only links written outside a layer: a query answered
 * while a mutation is on its way writes into its own layer behind that mutation's
 * (commutativity), so an object only such a query shows counts as one it holds no link to. When
 * the mutation's result is that object, Graphcache takes it for a create all the same: a rename
 * asks every query of the type again.
 *
 * The first two tests hold README's "Graphcache (9.0.3) asks one kind of query itself all the
 * same" and the empty-updater advice under "The same object again, by its key". The last pins
 * the hole: when it fails, upstream changed it (then A7 in again-compiled.test.ts turns green on
 * Graphcache: flip its `it.fails`).
 */
import { Client, fetchExchange, gql, type OperationResult } from '@urql/core';
import type { CacheExchangeOpts } from '@urql/exchange-graphcache';
import { normalizedCache as cacheExchange } from '../src/graphcache.ts';
import { pipe, subscribe } from 'wonka';
import { expect, it } from 'vitest';

const Details = gql`
  query Details($id: ID!) {
    node(id: $id) { __typename id ... on Todo { __typename id author { __typename id name } } }
  }
`;
const List = gql`query List { todos { __typename id text } }`;
const Add = gql`mutation Add($text: String!) { addTodo(text: $text) { __typename id text } }`;
const Rename = gql`mutation Rename($id: ID!, $text: String!) { renameTodo(id: $id, text: $text) { __typename id text } }`;

type Todo = { __typename: 'Todo'; id: string; text: string; author: { __typename: 'User'; id: string; name: string } };

/** A client over a server of two todos whose mutations answer when the test lets them. */
function setup(options: CacheExchangeOpts = {}) {
  const todos: Todo[] = [
    { __typename: 'Todo', id: 't1', text: 'one', author: { __typename: 'User', id: 'u1', name: 'Ada' } },
    { __typename: 'Todo', id: 't2', text: 'two', author: { __typename: 'User', id: 'u2', name: 'Grace' } },
  ];
  const holds: (() => void)[] = [];
  const sent: string[] = [];
  const client = new Client({
    url: 'http://localhost/graphql',
    exchanges: [cacheExchange(options), fetchExchange],
    preferGetMethod: false,
    fetch: async (_url, init) => {
      const { operationName, variables = {} } = JSON.parse(String(init?.body)) as {
        operationName: string;
        variables?: { id?: string; text?: string };
      };
      sent.push(variables.id ? `${operationName}(${variables.id})` : operationName);
      const respond = (todo: Todo) => ({ __typename: todo.__typename, id: todo.id, text: todo.text });
      if (operationName === 'Add' || operationName === 'Rename') {
        // The server runs the mutation at once; its answer waits.
        let todo = todos.find((each) => each.id === variables.id);
        if (todo) todo.text = variables.text!;
        else
          todos.push(
            (todo = {
              __typename: 'Todo',
              id: 'n1',
              text: variables.text!,
              author: { __typename: 'User', id: 'u3', name: 'Linus' },
            }),
          );
        await new Promise<void>((resolve) => holds.push(resolve));
        return Response.json({ data: { [operationName === 'Add' ? 'addTodo' : 'renameTodo']: respond(todo) } });
      }
      if (operationName === 'List') return Response.json({ data: { todos: todos.map(respond) } });
      return Response.json({ data: { node: todos.find((todo) => todo.id === variables.id) ?? null } });
    },
  });
  const until = async (check: () => boolean) => {
    while (!check()) await new Promise((resolve) => setTimeout(resolve, 2));
  };
  const readers: { unsubscribe(): void }[] = [];
  /** Reads one todo's details, as a row of a list would; resolves once it has an answer. */
  const read = async (id: string) => {
    const results: OperationResult[] = [];
    readers.push(
      pipe(
        client.query(Details, { id }),
        subscribe((result) => results.push(result)),
      ),
    );
    await until(() => results.length > 0);
  };
  /** Sends a mutation and resolves with what was sent from when its answer was let go. */
  const mutate = async (send: () => Promise<OperationResult>, meanwhile = async () => {}) => {
    const holding = holds.length;
    const done = send();
    await until(() => holds.length > holding);
    await meanwhile();
    const before = sent.length;
    holds[holding]!();
    await done;
    await new Promise((resolve) => setTimeout(resolve, 30));
    return sent.slice(before);
  };
  const close = () => readers.forEach((reader) => reader.unsubscribe());
  return { client, sent, read, mutate, close };
}

it('a mutation without an updater whose result is an object Graphcache has not seen asks again every query that reads an object of its type, a list or not', async () => {
  const { client, read, mutate, close } = setup();
  await read('t1');
  await read('t2');
  expect(await mutate(() => client.mutation(Add, { text: 'three' }).toPromise())).toEqual([
    'Details(t1)',
    'Details(t2)',
  ]);
  close();
});

it('with an updater for the mutation, even an empty one, nothing is asked again', async () => {
  const { client, read, mutate, close } = setup({ updates: { Mutation: { addTodo: () => {} } } });
  await read('t1');
  await read('t2');
  expect(await mutate(() => client.mutation(Add, { text: 'three' }).toPromise())).toEqual([]);
  close();
});

it('a rename whose todo a query showed before it was sent asks nothing again', async () => {
  const { client, read, mutate, close } = setup();
  await read('t1');
  await client.query(List, {}).toPromise();
  expect(await mutate(() => client.mutation(Rename, { id: 't2', text: 'two!' }).toPromise())).toEqual([]);
  close();
});

it('a rename whose todo only a query answered while it was on its way showed is taken for a create: every other todo is asked again', async () => {
  const { client, read, mutate, close } = setup();
  await read('t1');
  // The list is answered while the rename is on its way: its link to t2 is in the list's layer.
  const asked = await mutate(
    () => client.mutation(Rename, { id: 't2', text: 'two!' }).toPromise(),
    async () => void (await client.query(List, {}).toPromise()),
  );
  // Expected: [] as in the test above (t2 is in the cache: the list shows it).
  expect(asked).toEqual(['Details(t1)']);
  close();
});
