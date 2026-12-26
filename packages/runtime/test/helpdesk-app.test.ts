/**
 * The help desk of the compiler's fixture (`compiler/test/fixtures/helpdesk`), compiled as an
 * app is and rendered with React on urql's document cache: what "Close ticket" sends. The
 * ticket screen is patched in full by `setStatus`'s result and is not asked again; the
 * timeline (a field with arguments), the bell (a link to the ticket from a notification) and
 * the viewer (a link to a member from the root, which the result links to) are.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, cacheExchange, fetchExchange } from '@urql/core';
import { buildSchema, execute, parse } from 'graphql';
import { Window } from 'happy-dom';
import { afterAll, describe, expect, it } from 'vitest';
import { Compiler, resolveConfig, type BackendName } from '../../compiler/src/index.ts';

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
const { lineOf, requestLog } = await import('../src/testing.ts');
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Object.assign(globalThis, { React });

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../../compiler/test/fixtures/helpdesk');
const scratch = join(here, '.scratch', `helpdesk-${process.pid}`);
const schema = buildSchema(readFileSync(join(root, 'schema.graphql'), 'utf8'));

/** Compiles the fixture's modules where the test can import them, on the generated module's runtime. */
async function compile(backend: BackendName): Promise<string> {
  const compiler = await Compiler.create(
    resolveConfig({ root, schema: 'schema.graphql', backend, mutationResults: 'shared' }),
  );
  const out = join(scratch, backend);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  writeFileSync(
    join(out, 'graphql.ts'),
    `export { startQuery, startMutation } from ${JSON.stringify(join(here, '../src/react.ts'))};\n`,
  );
  try {
    for (const name of readdirSync(join(root, 'src'))) {
      if (!/\.tsx$/.test(name)) continue;
      const result = compiler.transform(join(root, 'src', name), undefined, { verify: true });
      expect(result?.diagnostics.filter((diagnostic) => diagnostic.severity === 'error')).toEqual([]);
      const code = result!.code!.replace(
        /from\s*"@tactiql\/runtime(?:\/react)?"/g,
        `from ${JSON.stringify(join(here, '../src/index.ts'))}`,
      );
      writeFileSync(join(out, name), code);
    }
  } finally {
    compiler.close();
  }
  return out;
}

/** The help desk's server: ticket t1 assigned to the viewer, one notification about it. */
function server() {
  const state = { status: 'OPEN', events: ['opened'] };
  const viewer = {
    __typename: 'Member',
    id: 'm1',
    name: 'Ada',
    email: 'ada@example.com',
    role: 'agent',
    assignedTicket: () => ticket(),
  };
  const ticket = () => ({
    __typename: 'Ticket',
    id: 't1',
    number: 7,
    subject: 'Printer',
    status: state.status,
    priority: 'HIGH',
    updatedAt: `${state.events.length}`,
    internalNote: null,
    assignee: viewer,
    customer: { __typename: 'Customer', id: 'c1', name: 'Bea', company: 'Acme', ticketCount: 1 },
    watchers: [],
    address: null,
    timeline: ({ first }: { first: number }) =>
      state.events.slice(0, first).map((text, index) => ({ __typename: 'TimelineEvent', id: `e${index}`, text })),
  });
  const rootValue = {
    viewer: () => viewer,
    ticket: () => ticket(),
    notifications: () => [{ __typename: 'Notification', id: 'n1', read: false, text: 'New ticket', ticket: ticket() }],
    setStatus: ({ status }: { status: string }) => {
      state.status = status;
      state.events.push(`status ${status}`);
      return ticket();
    },
  };
  const fetch = async (_url: unknown, init?: { body?: unknown }) => {
    const body = JSON.parse(String(init?.body)) as { query: string; variables?: Record<string, unknown> };
    const result = await execute({
      schema,
      document: parse(body.query),
      rootValue,
      variableValues: body.variables ?? {},
    });
    return Response.json(JSON.parse(JSON.stringify(result)));
  };
  return new Client({
    url: 'http://localhost/graphql',
    exchanges: [cacheExchange, fetchExchange],
    fetch,
    preferGetMethod: false,
  });
}

const wait = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe.each<BackendName>(['typescript', 'tsrs'])('the help desk, compiled (%s)', (backend) => {
  it('"Close ticket" sends the mutation, then the timeline and the bell: the ticket screen is patched, the viewer is the assignee it names', async () => {
    const out = await compile(backend);
    const load = async (name: string) =>
      (await import(/* @vite-ignore */ join(out, `${name}.tsx`))) as Record<string, (props: object) => unknown>;
    const { TicketPage } = await load('TicketPage');
    const { Timeline } = await load('Timeline');
    const { BellMenu } = await load('BellMenu');
    const { ViewerBadge } = await load('ViewerBadge');
    const client = server();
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
          ),
        ),
      ),
    );
    for (let i = 0; i < 100 && !container.querySelector('#subject'); i++) await wait(5);
    expect(container.querySelector('#subject')!.textContent).toBe('#7 Printer OPEN HIGH');
    // Effects ran, as they have before a person clicks.
    await wait(50);
    const log = requestLog(client);
    await act(async () => (container.querySelector('#close') as unknown as { click(): void }).click());
    for (let i = 0; i < 100 && container.querySelector('#timeline')!.textContent !== 'openedstatus CLOSED'; i++)
      await wait(5);
    await wait(50);
    const sent = log.filter((entry) => entry.outcome === 'network');
    expect(sent.map(lineOf)[0]).toBe('mutation setStatus (call)');
    // Asked again, by name, with the rule that asked.
    expect(Object.fromEntries(sent.slice(1).map((entry) => [entry.operation, entry.cause?.rule]))).toEqual({
      // `tactiql print`'s words (decision F of QA9): the entry as the compiler wrote it, a link with where it is from.
      TimelineQuery: 'reads Ticket.timeline(first:)',
      BellMenuQuery: 'link to Ticket from Notification',
    });
    expect(sent).toHaveLength(3);
    // Left alone: the ticket screen, patched by the result; the viewer's badge, for the result
    // names the assignee by key only (`assignee { id }`), and that is the viewer it holds.
    expect(sent[0]!.skipped).toEqual([
      { operation: 'TicketPageQuery', variables: { id: 't1' }, rule: 'patched' },
      { operation: 'ViewerBadgeQuery', variables: {}, rule: 'holds the Member the result names' },
    ]);
    expect(container.querySelector('#subject')!.textContent).toBe('#7 Printer CLOSED HIGH');
    log.stop();
    await act(async () => screen.unmount());
  });
});
