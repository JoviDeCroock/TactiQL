/**
 * Fields types return differently (own-names-compiled.test.ts) where a result does not come whole from the network: in
 * a `<Later>` part, in the retry of one that failed, and in what a server sends the browser with `<Hydrate>`.
 */
import { rmSync } from 'node:fs';
import { buildSchema, experimentalExecuteIncrementally, getOperationAST, parse, validate } from 'graphql';
import { Window } from 'happy-dom';
import { afterAll, describe, expect, it } from 'vitest';
import { connect } from '../src/client.ts';
import { Hydrate } from '../src/hydrate.ts';
import { restore } from '../src/hydration/restore.ts';
import type { HydrationPayload } from '../src/hydration.ts';
import { build, scratch, viewOf, type Framework } from './compiled-project.ts';
import { until } from './scenarios.ts';

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const sdl = `
directive @defer(label: String, if: Boolean! = true) on FRAGMENT_SPREAD | INLINE_FRAGMENT
type Query { job(id: ID!): Job }
type Job { id: ID! name: String! events: [Event!]! }
union Event = Started | Failed
type Started { id: ID! at: Int! }
type Failed { id: ID! at: String }
`;
const schema = buildSchema(sdl);

const files = {
  'Page.tsx': `import { connect, defineQuery, Later, startQuery, type Job } from './graphql';
export { connect };
export const events = defineQuery((query, id: string) => query.job({ id })?.events.map((event) => event.at) ?? []);
function Events({ job }: { job: Job }) {
  return <i>{job.events.map((event) => event.at).join(',')}</i>;
}
export function Page() {
  const job = startQuery().job({ id: 'j' });
  if (!job) return null;
  return <p>{job.name}:<Later pending="…" fallback={(_error: Error, retry: () => void) => <button onClick={retry}>again</button>}><Events job={job} /></Later></p>;
}
`,
};
const config = { refetch: { Job: 'job' } };

function server() {
  const state = { requests: [] as string[], fails: false };
  const fetch = async (_input: unknown, init?: RequestInit) => {
    const { query, variables } = JSON.parse(String(init?.body)) as {
      query: string;
      variables: Record<string, unknown>;
    };
    const document = parse(query);
    expect(validate(schema, document)).toEqual([]);
    state.requests.push(getOperationAST(document)!.name!.value);
    const { fails } = state;
    const events = async () => {
      if (fails) throw new Error('no events');
      return [
        { __typename: 'Started', id: 's', at: 7 },
        { __typename: 'Failed', id: 'f', at: 'noon' },
      ];
    };
    const result = await experimentalExecuteIncrementally({
      schema,
      document,
      variableValues: variables,
      rootValue: { job: { id: 'j', name: 'load', events } },
    });
    if (!('initialResult' in result)) return Response.json(result);
    const payloads: unknown[] = [result.initialResult];
    for await (const payload of result.subsequentResults) payloads.push(payload);
    const body = payloads.map((each) => `\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(each)}\r\n---`);
    return new Response(`---${body.join('')}--\r\n`, {
      headers: { 'Content-Type': 'multipart/mixed; boundary="-"; deferSpec=20220824' },
    });
  };
  return { state, fetch: fetch as typeof globalThis.fetch };
}

it('a server sends what it fetched, and the browser reads it by the names without asking', async () => {
  const { exports } = await build('own-names-parts', 'react', sdl, files, 'Page.tsx', config);
  const { state, fetch } = server();
  const url = 'http://localhost/graphql';
  const api = connect({ url, fetch, preferGetMethod: false });
  expect(await api.fetch(exports.events, 'j')).toEqual([7, 'noon']);
  const payload = ((await Hydrate({ api, url })) as unknown as { props: HydrationPayload }).props;
  expect(Object.keys(payload.results)).toHaveLength(1);
  state.requests.length = 0;
  const tab = connect({ url, fetch, preferGetMethod: false });
  restore(tab.client, payload);
  expect(await tab.fetch(exports.events, 'j', { context: { requestPolicy: 'cache-first' } } as never)).toEqual([
    7,
    'noon',
  ]);
  expect(state.requests).toEqual([]);
});

describe.each<Framework>(['react', 'preact'])('a part that comes later (%s)', (framework) => {
  it.each([false, true])('is read by the names (its first try fails: %s)', async (fails) => {
    const window = new Window({ url: 'http://localhost/' });
    for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
      Object.defineProperty(globalThis, key, {
        value: key === 'window' ? window : window[key],
        configurable: true,
        writable: true,
      });
    }
    const { exports } = await build('own-names-parts', framework, sdl, files, 'Page.tsx', config);
    const { state, fetch } = server();
    state.fails = fails;
    const { client } = connect({ url: 'http://localhost/graphql', fetch, preferGetMethod: false });
    const view = await viewOf(framework, window as never);
    const { h, bindings } = view;
    view.render(
      h(bindings.Provider, { value: client }, h(bindings.QueryBoundary, { pending: 'loading' }, h(exports.Page, {}))),
    );
    try {
      if (fails) {
        await until(() => expect(view.text()).toBe('load:again'));
        state.fails = false;
        view.click('again');
      }
      await until(() => expect(view.text()).toBe('load:7,noon'));
      expect(state.requests).toEqual(fails ? ['PageQuery', 'Page_Events_retry'] : ['PageQuery']);
    } finally {
      view.unmount();
    }
  });
});
