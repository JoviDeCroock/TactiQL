/**
 * What `tactiql print <mutation>` says is asked again after a mutation call (`asks` of
 * `tactiql print --json`: `mutationAsks`, from all the call says, its `refetch` included)
 * against what the request log says was asked, on the compiler's help desk fixture compiled
 * as an app compiles it, every query of the fixture mounted. Each call is a call site of the
 * fixture (the operation is per call site): the fixture's own, and two more this test adds
 * (`refetch: false`, `refetch: ['Notification']`).
 *
 * The contract, per scenario and query: print's `yes` is asked, `no` is not, `may` (the data
 * decides: print says on what) is either. Beside it: every request a mutation causes has a
 * `cause.rule` a person can read, in print's words (one of the reasons print gives); a query
 * print names that is not asked is in the mutation's `skipped` with the reason.
 *
 * urql's document cache, and Graphcache: there the fixture is compiled as a project on Graphcache
 * is (`graphcache: true`), and print's verdict is its rule (a query that holds an object of the
 * result and reads a field the result does not carry: `reads Ticket.address`) and the call's
 * own asks. Compiled with both backends: print says the same on each, and the run uses tsrs's
 * artifacts.
 * The table is printed, one row per scenario and mounted query.
 */
import { appendFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, cacheExchange, fetchExchange, type Exchange } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { buildSchema, execute, parse } from 'graphql';
import { Window } from 'happy-dom';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import {
  Compiler,
  mutationAsks,
  resolveConfig,
  type AfterMutation,
  type LinkedOperation,
  type MutationAsk,
  type MutationCache,
} from '../../compiler/src/index.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}
const React = await import('react');
const { createRoot } = await import('react-dom/client');
const { act } = await import('react');
const { Provider } = await import('../src/react.ts');
const { requestLog } = await import('../src/testing.ts');
const { mutationExecutor } = await import('../src/client.ts');
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Object.assign(globalThis, { React });

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, '../../compiler/test/fixtures/helpdesk');
const scratch = join(here, '.scratch', `print-helpdesk-${process.pid}`);
const schema = buildSchema(readFileSync(join(fixture, 'schema.graphql'), 'utf8'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The calls this test adds to the fixture's `Actions`: the same mutation with a `refetch` option. */
const ADDED = `
export function Options({ id }: { id: string }) {
  const mutation = startMutation();
  const quiet = () => mutation.setStatus({ id, status: 'CLOSED' }, { refetch: false });
  const bell = () => mutation.setStatus({ id, status: 'CLOSED' }, { refetch: ['Notification'] });
  return [quiet, bell];
}
`;

function server() {
  const members: Record<string, { id: string; name: string }> = {
    m1: { id: 'm1', name: 'Ada' },
    m2: { id: 'm2', name: 'Grace' },
  };
  const state = {
    tickets: [
      { id: 't1', number: 7, subject: 'Printer', status: 'OPEN', assignee: 'm1' as string | null, events: ['opened'] },
      { id: 't2', number: 8, subject: 'Login', status: 'OPEN', assignee: 'm2' as string | null, events: ['opened'] },
    ],
    requests: [] as string[],
  };
  const member = (id: string | null): unknown =>
    id && {
      __typename: 'Member',
      ...members[id],
      email: `${id}@example.com`,
      role: 'agent',
      assignedTicket: () => ticket(state.tickets.find((each) => each.assignee === id)?.id ?? null),
    };
  const customer = { __typename: 'Customer', id: 'c1', name: 'Bea', company: 'Acme', ticketCount: 2 };
  const ticket = (id: string | null): unknown => {
    const found = state.tickets.find((each) => each.id === id);
    return (
      found && {
        __typename: 'Ticket',
        id: found.id,
        number: found.number,
        subject: found.subject,
        status: found.status,
        priority: 'HIGH',
        updatedAt: `${found.events.length}`,
        internalNote: null,
        assignee: () => member(found.assignee),
        customer,
        watchers: () => [member('m2')],
        address: { __typename: 'Address', city: 'Ghent' },
        timeline: ({ first }: { first: number }) =>
          found.events
            .slice(0, first)
            .map((text, index) => ({ __typename: 'TimelineEvent', id: `${found.id}e${index}`, text })),
      }
    );
  };
  const setStatus = ({ id, status }: { id: string; status: string }) => {
    const found = state.tickets.find((each) => each.id === id)!;
    found.status = status;
    found.events.push(`status ${status}`);
    return ticket(id);
  };
  const rootValue = {
    viewer: () => member('m1'),
    ticket: ({ id }: { id: string }) => ticket(id),
    tickets: ({ status }: { status?: string }) =>
      state.tickets.filter((each) => !status || each.status === status).map((each) => ticket(each.id)),
    ticketPages: () => ({
      __typename: 'TicketConnection',
      edges: state.tickets.map((each) => ({ __typename: 'TicketEdge', cursor: each.id, node: ticket(each.id) })),
      pageInfo: { __typename: 'PageInfo', hasNextPage: false, endCursor: null },
    }),
    notifications: () => [
      { __typename: 'Notification', id: 'n1', read: false, text: 'New ticket', ticket: ticket('t1') },
    ],
    node: ({ id }: { id: string }) => ticket(id) ?? member(id),
    search: () => [ticket('t1'), customer],
    customers: () => [customer],
    setStatus,
    setStatusPayload: (args: { id: string; status: string }) => ({
      __typename: 'StatusPayload',
      ticket: setStatus(args),
    }),
    assignTicket: ({ id, assignee }: { id: string; assignee: string | null }) => {
      state.tickets.find((each) => each.id === id)!.assignee = assignee ?? null;
      return ticket(id);
    },
    closeAll: () => state.tickets.map((each) => setStatus({ id: each.id, status: 'CLOSED' })),
    markRead: () => true,
  };
  const fetch = async (_url: unknown, init?: { body?: unknown }) => {
    const body = JSON.parse(String(init?.body)) as {
      query: string;
      operationName: string;
      variables?: Record<string, unknown>;
    };
    state.requests.push(body.operationName);
    const result = await execute({
      schema,
      document: parse(body.query),
      rootValue,
      variableValues: body.variables ?? {},
    });
    if (result.errors) throw new Error(`${body.operationName}: ${result.errors[0]!.message}`);
    return Response.json(JSON.parse(JSON.stringify(result)));
  };
  return {
    client: (cache: Exchange) =>
      new Client({ url: 'http://localhost/graphql', exchanges: [cache, fetchExchange], fetch, preferGetMethod: false }),
    state,
  };
}

type Refetch = false | readonly string[] | undefined;

type Rule = { readonly cache: MutationCache; readonly rows: readonly AfterMutation[] };

/**
 * The fixture compiled by one backend: its operations, the rule after each mutation as print has
 * it (by the mutation's name), and its modules (tsrs's) written as an app's build would.
 * `graphcache`: compiled as a project on Graphcache.
 */
async function compile(backend: 'typescript' | 'tsrs', out?: string, graphcache = false) {
  const root = join(scratch, `${backend}${graphcache ? '-graphcache' : ''}`);
  rmSync(root, { recursive: true, force: true });
  cpSync(fixture, root, { recursive: true });
  writeFileSync(join(root, 'src', 'mutations.tsx'), readFileSync(join(root, 'src', 'mutations.tsx'), 'utf8') + ADDED);
  // Said either way: the copy is under a package that depends on Graphcache, which the compiler would take as the app's.
  const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend, graphcache }));
  try {
    const operations = compiler.check().operations;
    if (out) {
      mkdirSync(out, { recursive: true });
      writeFileSync(
        join(out, 'graphql.ts'),
        `export { startQuery, startMutation, startPages } from ${JSON.stringify(join(here, '../src/react.ts'))};\n`,
      );
      for (const name of ['TicketPage', 'Timeline', 'BellMenu', 'ViewerBadge', 'places', 'mutations']) {
        const result = compiler.transform(join(root, 'src', `${name}.tsx`), undefined, { verify: true });
        writeFileSync(
          join(out, `${name}.tsx`),
          result!.code!.replace(
            /from\s*"@tactiql\/runtime(?:\/react)?"/g,
            `from ${JSON.stringify(join(here, '../src/index.ts'))}`,
          ),
        );
      }
    }
    const queries = queriesOf(operations);
    const rules = new Map<string, Rule>(
      operations
        .filter((each) => each.kind === 'mutation')
        .map((each) => [each.name, compiler.afterMutation(each, queries)] as const),
    );
    return { operations, rules };
  } finally {
    compiler.close();
  }
}

/** The artifact literals a compiled module carries, by operation name. */
function artifactsIn(code: string): Map<string, Record<string, unknown>> {
  const out = new Map<string, Record<string, unknown>>();
  for (const match of code.matchAll(/const \$tactiql_(\w+) = /g)) {
    const start = match.index! + match[0].length;
    try {
      const artifact = JSON.parse(code.slice(start, code.indexOf('};', start) + 1)) as Record<string, unknown>;
      out.set(String(artifact.name), artifact);
    } catch {
      /* not an artifact literal */
    }
  }
  return out;
}

const scenarios: { name: string; field: string; variables: Record<string, unknown>; refetch?: Refetch }[] = [
  {
    name: 'setStatus(t1, CLOSED): the ticket every by-id query holds',
    field: 'setStatus',
    variables: { id: 't1', status: 'CLOSED' },
  },
  {
    name: 'setStatus(t2, CLOSED): a ticket no by-id query holds',
    field: 'setStatus',
    variables: { id: 't2', status: 'CLOSED' },
  },
  { name: 'setStatus(t1, OPEN): changes nothing', field: 'setStatus', variables: { id: 't1', status: 'OPEN' } },
  {
    name: 'setStatus(t1, CLOSED), { refetch: false }',
    field: 'setStatus',
    variables: { id: 't1', status: 'CLOSED' },
    refetch: false,
  },
  {
    name: "setStatus(t1, CLOSED), { refetch: ['Notification'] }",
    field: 'setStatus',
    variables: { id: 't1', status: 'CLOSED' },
    refetch: ['Notification'],
  },
  { name: 'setStatusPayload(t1, CLOSED)', field: 'setStatusPayload', variables: { id: 't1', status: 'CLOSED' } },
  { name: 'assignTicket(t1 → m2): moves the assignee', field: 'assignTicket', variables: { id: 't1', assignee: 'm2' } },
  { name: 'assignTicket(t1 → null)', field: 'assignTicket', variables: { id: 't1', assignee: null } },
  { name: 'assignTicket(t1 → m1): the same assignee', field: 'assignTicket', variables: { id: 't1', assignee: 'm1' } },
  { name: 'closeAll()', field: 'closeAll', variables: {} },
  {
    name: "markRead(n1), { refetch: ['Notification'] }",
    field: 'markRead',
    variables: { id: 'n1' },
    refetch: ['Notification'],
  },
];

/** The call site a scenario makes: the mutation of its root field whose call gives its `refetch`. */
function callOf(operations: readonly LinkedOperation[], field: string, refetch: Refetch): LinkedOperation {
  const matches = (operation: LinkedOperation) => {
    const given = operation.refetch;
    if (refetch === undefined) return !given || given.kind === 'none';
    if (refetch === false) return given?.kind === 'false';
    return given?.kind === 'types' && given.types.join() === refetch.join();
  };
  const found = operations.find(
    (operation) =>
      operation.kind === 'mutation' &&
      new RegExp(`^\\s*mutation\\b[^{]*\\{\\s*${field}\\b`).test(operation.document) &&
      matches(operation),
  );
  if (!found) throw new Error(`no call of ${field} with refetch ${JSON.stringify(refetch)}`);
  return found;
}

const wait = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
type App = {
  operations: readonly LinkedOperation[];
  rules: ReadonlyMap<string, Rule>;
  artifacts: Map<string, Record<string, unknown>>;
  out: string;
};
const apps = {} as Record<'document' | 'Graphcache', App>;
let operations: readonly LinkedOperation[];
let typescript: readonly LinkedOperation[];

/** A compile that wrote its modules to `out`, with the artifacts they carry. */
async function app(out: string, graphcache: boolean): Promise<App> {
  const compiled = await compile('tsrs', out, graphcache);
  return {
    ...compiled,
    out,
    artifacts: new Map(
      ['TicketPage', 'mutations'].flatMap((name) => [...artifactsIn(readFileSync(join(out, `${name}.tsx`), 'utf8'))]),
    ),
  };
}

beforeAll(async () => {
  apps.document = await app(join(scratch, 'app'), false);
  apps.Graphcache = await app(join(scratch, 'app-graphcache'), true);
  operations = apps.document.operations;
  typescript = (await compile('typescript')).operations;
}, compileLimit(2));

function queriesOf(linked: readonly LinkedOperation[]) {
  return linked.filter((operation) => operation.kind === 'query');
}

describe('tactiql print <mutation> against the request log, on the help desk fixture', () => {
  it('print says the same compiled by either backend', () => {
    for (const scenario of scenarios) {
      const verdicts = (linked: readonly LinkedOperation[]) =>
        mutationAsks(callOf(linked, scenario.field, scenario.refetch), queriesOf(linked));
      expect(verdicts(typescript), scenario.name).toEqual(verdicts(operations));
    }
  });

  for (const cache of ['document', 'Graphcache'] as const) {
    it(
      `[${cache}] every scenario: print's yes is asked, no is not, may is either; each ask says why, in print's words`,
      async () => {
        const { operations, rules, artifacts, out } = apps[cache];
        const load = async (name: string) =>
          (await import(/* @vite-ignore */ join(out, `${name}.tsx`))) as Record<string, (props: object) => unknown>;
        const { TicketPage } = await load('TicketPage');
        const { Timeline } = await load('Timeline');
        const { BellMenu } = await load('BellMenu');
        const { ViewerBadge } = await load('ViewerBadge');
        const { Queue, Pinned, Watchers, Assigned, TicketFeed, Found } = await load('places');
        const queries = queriesOf(operations);
        const table: string[] = [
          '| scenario | query | print says | request log says | agree |',
          '| --- | --- | --- | --- | --- |',
        ];
        const disagreements: string[] = [];
        for (const scenario of scenarios) {
          const linked = callOf(operations, scenario.field, scenario.refetch);
          const artifact = artifacts.get(linked.name)!;
          expect(artifact, `artifact of ${linked.name}`).toBeTruthy();
          // Print's verdict by the project's rule: urql's document cache's, or Graphcache's.
          const asks = new Map(
            mutationAsks(linked, queries, [], rules.get(linked.name)).map((ask) => [ask.query, ask]),
          );
          const said = (query: string): MutationAsk => asks.get(query)!;
          const { client: make, state } = server();
          const client = make(cache === 'Graphcache' ? graphcache() : cacheExchange);
          const container = window.document.createElement('div') as unknown as HTMLElement;
          const screen = createRoot(container);
          const h = React.createElement;
          await act(async () =>
            screen.render(
              h(
                Provider,
                { value: client },
                h(
                  React.Suspense,
                  { fallback: 'loading' },
                  h(TicketPage as never, { id: 't1' }),
                  h(Timeline as never, { id: 't1' }),
                  h(BellMenu as never),
                  h(ViewerBadge as never),
                  h(Queue as never),
                  h(Pinned as never, { id: 't1' }),
                  h(Watchers as never, { id: 't1' }),
                  h(Assigned as never),
                  h(TicketFeed as never),
                  h(Found as never, { id: 't1', text: 'x' }),
                ),
              ),
            ),
          );
          for (let i = 0; i < 200 && !container.querySelector('#subject'); i++) await wait(5);
          await wait(80);
          const mounted = new Set(state.requests);
          const log = requestLog(client);
          await act(
            async () =>
              void (await mutationExecutor(client)(
                artifact as never,
                scenario.field,
                scenario.variables,
                (scenario.refetch === undefined ? {} : { refetch: scenario.refetch }) as never,
              )),
          );
          await wait(150);
          const entry = log.find((each) => each.kind === 'mutation')!;
          // A feed's page is logged as a page (`page places_TicketFeed_feedPagesQuery`).
          const sent = log.filter(
            (each) =>
              (each.kind === 'query' || each.kind === 'page') && each.outcome === 'network' && each.reason !== 'mount',
          );
          // Every request the mutation causes says why, in words a person can read.
          for (const each of sent) {
            expect(
              each.cause?.rule ?? (each.reason === 'stale' ? each.cause?.name : undefined),
              `${scenario.name} › ${each.operation}: ${each.reason} without a cause.rule`,
            ).toBeTruthy();
          }
          const asked = new Map<string, string[]>();
          for (const each of sent)
            asked.set(each.operation, [
              ...(asked.get(each.operation) ?? []),
              each.cause?.rule ?? `${each.reason} (${each.cause?.name})`,
            ]);
          const skipped = new Map<string, string[]>();
          for (const skip of entry.skipped ?? [])
            skipped.set(skip.operation, [...(skipped.get(skip.operation) ?? []), skip.rule]);
          for (const query of queries) {
            if (!mounted.has(query.name)) continue;
            const verdict = said(query.name);
            const printed =
              verdict.asked === 'no'
                ? 'not asked again'
                : `${verdict.asked === 'yes' ? 'asked again' : 'may be asked again'}: ${verdict.why.join('; ')}`;
            const ran = asked.has(query.name)
              ? `asked ×${asked.get(query.name)!.length}: ${[...new Set(asked.get(query.name))].join('; ')}`
              : skipped.has(query.name)
                ? `left alone: ${skipped.get(query.name)!.join('; ')}`
                : 'not asked, not listed as skipped';
            const was = asked.has(query.name);
            const agree = verdict.asked === 'may' || (verdict.asked === 'yes') === was;
            table.push(
              `| ${scenario.name} | ${query.name} | ${printed} | ${ran} | ${agree ? (verdict.asked === 'may' ? 'conditional' : 'yes') : '**NO**'} |`,
            );
            if (!agree) disagreements.push(`${scenario.name} › ${query.name}: print "${printed}", runtime "${ran}"`);
            // The log's words are print's: each rule of an ask is one of the reasons print gives (a condition aside).
            if (was) {
              // The detail in parentheses is each side's own (print's condition, the log's `Member only named by the result`).
              // A field's arguments the log names as `(…)`: its alias does not say them.
              const base = (words: string) => words.replace(/ \(.*\)$/, '').replace(/\([^)]*\)/g, '(…)');
              for (const rule of new Set(asked.get(query.name))) {
                if (!verdict.why.some((why) => base(why) === base(rule)))
                  disagreements.push(
                    `${scenario.name} › ${query.name}: the log says "${rule}", print "${verdict.why.join('; ')}"`,
                  );
              }
            }
            // A query print names that the run did not ask: the mutation's entry says why.
            if (!was && verdict.asked !== 'no' && cache === 'document' && !skipped.has(query.name)) {
              disagreements.push(
                `${scenario.name} › ${query.name}: print "${printed}"; not asked, and not in the mutation's skipped`,
              );
            }
          }
          log.stop();
          await act(async () => screen.unmount());
        }
        // With `TACTIQL_PRINT_TABLE=<file>`, the table goes to that file (a passing test's console is not shown).
        if (process.env.TACTIQL_PRINT_TABLE)
          appendFileSync(process.env.TACTIQL_PRINT_TABLE, `[${cache}]\n${table.join('\n')}\n\n`);
        expect(disagreements).toEqual([]);
      },
      compileLimit(3),
    );
  }
});
