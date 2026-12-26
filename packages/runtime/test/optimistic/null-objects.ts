/**
 * Results with null where the query has an object: a link set over null below an interface or a union,
 * and an insert whose result has null in place of the object. Run by `suite.ts`.
 */
import { cacheExchange } from '@urql/core';
import { describe, expect, it } from 'vitest';
import { normalizedCache as graphcache } from '../../src/graphcache.ts';
import { temporaryId, type OperationArtifact } from '../../src/index.ts';
import { createServer, gate, mutation, query, sleep } from '../optimistic.ts';
import { until } from '../scenarios.ts';
import type { OptimisticSuite } from './suite.ts';

export function nullObjects(suite: OptimisticSuite): void {
  const { h, startQuery, seen, Todos, Mutator, start, text } = suite;
  describe('a link set where the query has null, below an interface or union', () => {
    const caches = [
      ['document cache', () => cacheExchange],
      ['Graphcache', () => graphcache()],
    ] as const;
    const mentionLeads: OperationArtifact = {
      ...query(
        'LeadsQuery',
        'query LeadsQuery { mentions(first: 10) { __typename ... on User { id name } ... on Team { id size lead { __typename id name } } } }',
      ),
      typenames: ['Team', 'User'],
      open: ['[Team]', '[User]'],
      nullable: {
        'mentions|Team': { __typename: 0, id: 0, size: 0, lead: { __typename: 0, id: 0, name: 0 } },
        'mentions|Team.lead': { __typename: 0, id: 0, name: 0 },
        'mentions|User': { __typename: 0, id: 0, name: 0 },
      },
    };
    const relatedLead: OperationArtifact = {
      ...query(
        'RelatedLeadQuery',
        'query RelatedLeadQuery { todo(id: "t1") { __typename id related { __typename ... on User { id name } ... on Team { id size lead { __typename id name } } } } }',
      ),
      typenames: ['Team', 'Todo', 'User'],
      reads: { Team: ['lead', 'size'], Todo: ['related'], User: ['name'] },
      nullable: {
        'todo.related': {
          '|Team': { __typename: 0, id: 0, size: 0, lead: { __typename: 0, id: 0, name: 0 } },
          '|User': { __typename: 0, id: 0, name: 0 },
        },
        'todo.related|Team.lead': { __typename: 0, id: 0, name: 0 },
      },
    };
    const lead: OperationArtifact = {
      ...mutation(
        'LeadMutation',
        'mutation LeadMutation($team: ID!, $user: ID) { lead(team: $team, user: $user) { __typename id size lead { __typename id name } } }',
      ),
      optimistic: { keys: { Team: ['id'] }, fields: { lead: { keys: { User: ['id'] } } } },
      typenames: ['Team', 'User'],
      entities: { Team: { keys: ['id'], fields: ['lead', 'size'] }, User: { keys: ['id'], fields: ['name'] } },
    };
    type Team = { __typename: string; size?: number; lead?: { name: string } | null };
    const ledBy = (team: Team) =>
      team.__typename === 'Team' ? `team of ${team.size} led by ${team.lead?.name ?? '-'}` : '';
    function Leads() {
      const { mentions } = startQuery(mentionLeads) as unknown as { mentions: Team[] };
      return h('p', null, mentions.map(ledBy).join(' '));
    }
    function RelatedLead() {
      const { todo } = startQuery(relatedLead) as unknown as { todo: { related: Team } };
      return h('p', null, ledBy(todo.related));
    }
    const team = () => ({ __typename: 'Team', id: 'g1', size: 3, lead: null });
    const places = [
      [
        'an item of a list of a union',
        h(Leads, { key: 'leads' }),
        (server: ReturnType<typeof createServer>) => void (server.mentions = [team()]),
      ],
      [
        'a link to a union',
        h(RelatedLead, { key: 'related' }),
        (server: ReturnType<typeof createServer>) => void (server.mentions = [(server.todos[0]!.related = team())]),
      ],
    ] as const;
    for (const [cacheName, exchange] of caches) {
      for (const [place, view, fill] of places) {
        it(`${cacheName}, ${place}: an optimistic value's link shows at once`, async () => {
          const server = createServer();
          fill(server);
          const answer = gate();
          server.hold = ({ operation }) => (operation === 'LeadMutation' ? answer.promise : undefined);
          start(server.client(exchange()), view, h(Mutator, { key: 'mutator' }));
          await until(() => expect(text()).toBe('team of 3 led by -'));
          const done = seen.mutate(
            lead,
            'lead',
            { team: 'g1', user: 'u1' },
            { optimistic: { id: 'g1', lead: { id: 'u1', name: 'optimistic' } } },
          );
          try {
            await until(() => expect(text()).toBe('team of 3 led by optimistic'));
          } finally {
            answer.release();
            await done;
          }
          await until(() => expect(text()).toBe('team of 3 led by confirmed'));
        });

        it(`${cacheName}, ${place}: the result's link shows with refetch: false, and nothing is asked again`, async () => {
          const server = createServer();
          fill(server);
          start(server.client(exchange()), view, h(Mutator, { key: 'mutator' }));
          await until(() => expect(text()).toBe('team of 3 led by -'));
          const from = server.requests.length;
          await seen.mutate(lead, 'lead', { team: 'g1', user: 'u1' }, { refetch: false });
          await until(() => expect(text()).toBe('team of 3 led by confirmed'));
          await sleep(30);
          expect(server.requests.slice(from).map((request) => request.operation)).toEqual(['LeadMutation']);
        });
      }

      // Not below a union: the query's shape is known before any overlay (a view that rendered
      // before the mutation passed its shapes to nothing), and the result alone writes the link.
      it(`${cacheName}, a link of an object: the result's link set over null shows with refetch: false`, async () => {
        const server = createServer();
        const authorQuery: OperationArtifact = {
          ...query(
            'AuthorQuery',
            'query AuthorQuery { todo(id: "t1") { __typename id author { __typename id name } } }',
          ),
          typenames: ['Todo', 'User'],
          reads: { Todo: ['author'], User: ['name'] },
          nullable: { 'todo.author': { __typename: 0, id: 0, name: 0 } },
        };
        const assign: OperationArtifact = {
          ...mutation(
            'AssignMutation',
            'mutation AssignMutation($id: ID!, $author: ID) { assign(id: $id, author: $author) { __typename id author { __typename id name } } }',
          ),
          typenames: ['Todo', 'User'],
          entities: { Todo: { keys: ['id'], fields: ['author'] }, User: { keys: ['id'], fields: ['name'] } },
        };
        function Author() {
          return h('p', null, startQuery(authorQuery).todo!.author?.name ?? 'unassigned');
        }
        start(server.client(exchange()), h(Author, { key: 'author' }), h(Mutator, { key: 'mutator' }));
        await until(() => expect(text()).toBe('unassigned'));
        const from = server.requests.length;
        await seen.mutate(assign, 'assign', { id: 't1', author: 'u1' }, { refetch: false });
        await until(() => expect(text()).toBe('confirmed'));
        await sleep(30);
        expect(server.requests.slice(from).map((request) => request.operation)).toEqual(['AssignMutation']);
      });

      // The refetch rule: the result carries every field the query selects where it had null, so
      // the patch shows what a request would bring (a list of Team is asked again by its own rule).
      it(`${cacheName}, a link to a union: the result's link set over null is patched, not asked again`, async () => {
        const server = createServer();
        places[1][2](server);
        start(server.client(exchange()), places[1][1], h(Mutator, { key: 'mutator' }));
        await until(() => expect(text()).toBe('team of 3 led by -'));
        const from = server.requests.length;
        await seen.mutate(lead, 'lead', { team: 'g1', user: 'u1' });
        await until(() => expect(text()).toBe('team of 3 led by confirmed'));
        await sleep(30);
        expect(server.requests.slice(from).map((request) => request.operation)).toEqual(['LeadMutation']);
      });
    }
  });

  // `createTodo { todo errors }`: a create the server refuses answers `todo: null`. Nothing was
  // inserted: the value leaves the list and the list is not asked (the compiler names where the
  // result has the object, `inserted`).
  describe('an insert whose result has null in place of the object', () => {
    const caches = [
      ['document cache', () => cacheExchange],
      ['Graphcache', () => graphcache()],
    ] as const;
    const create: OperationArtifact = {
      ...mutation(
        'CreateMutation',
        'mutation CreateMutation($text: String!) { createTodo(text: $text) { __typename errors todo { __typename id done } } }',
        false,
      ),
      typenames: ['CreatePayload', 'Todo'],
      entities: { Todo: { keys: ['id'], fields: ['done'] } },
      inserted: { Todo: [['createTodo', 'todo']] },
    };
    for (const [cacheName, exchange] of caches) {
      for (const refetch of [undefined, false] as const) {
        const options = refetch === undefined ? 'the default refetch' : 'refetch: false';
        it(`${cacheName}, ${options}: refused, it inserts nothing and asks nothing`, async () => {
          const server = createServer();
          const answer = gate();
          server.hold = ({ operation }) => (operation === 'CreateMutation' ? answer.promise : undefined);
          start(server.client(exchange()), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
          await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
          const from = server.requests.length;
          const id = temporaryId();
          const done = seen.mutate(
            create,
            'createTodo',
            { text: ' ' },
            {
              insert: {
                into: { parent: null, key: 'todos', type: 'Todo' },
                value: { __typename: 'Todo', id, done: false },
              },
              ...(refetch === false ? { refetch } : {}),
            },
          );
          try {
            await until(() => expect(text()).toBe(`${id}:o t1:o t2:o t3:o t4:o t5:o`));
          } finally {
            answer.release();
          }
          expect(await done).toEqual({ __typename: 'CreatePayload', errors: ['text is empty'], todo: null });
          await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
          await sleep(30);
          expect(server.requests.slice(from).map((request) => request.operation)).toEqual(['CreateMutation']);
        });

        // Made: the default asks the list to confirm the row; refetch: false leaves it at the start,
        // the payload's todo in the value's place (the list is next asked by a refetch, a poll, ...).
        it(`${cacheName}, ${options}: made, its object takes the value's place and the list is ${refetch === false ? 'not asked' : 'asked'}`, async () => {
          const server = createServer();
          start(server.client(exchange()), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
          await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
          const from = server.requests.length;
          await seen.mutate(
            create,
            'createTodo',
            { text: 'new' },
            {
              insert: {
                into: { parent: null, key: 'todos', type: 'Todo' },
                value: { __typename: 'Todo', id: temporaryId(), done: false },
              },
              ...(refetch === false ? { refetch } : {}),
            },
          );
          await until(() => expect(text()).toBe('t6:o t1:o t2:o t3:o t4:o t5:o'));
          if (refetch === false) {
            await sleep(30);
            expect(server.requests.slice(from).map((request) => request.operation)).toEqual(['CreateMutation']);
          } else
            await until(() =>
              expect(server.requests.slice(from).map((request) => request.operation)).toEqual([
                'CreateMutation',
                'TodosQuery',
              ]),
            );
        });
      }
    }
  });

  // A reply names its author by key (`author { id }`); a feed shows the authors of its items.
  // Where the feed holds that user already, no link of it moved: its pages are not asked.
}
