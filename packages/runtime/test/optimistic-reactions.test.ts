/**
 * Values in an optimistic value (GitHub's reactions): `reactionGroups`, a list of objects
 * without key fields under the Issue or IssueComment that holds it, written whole, with
 * `reactors(first: 0)`, a field with arguments, in each item. One component, `ReactionBar`,
 * serves both types (`__typename: subject.__typename`), and no `useOptimistic`: the toggle shows
 * at once, a first reaction of its kind adds a group (`...(c ? [] : [{ ... }])`), and once the
 * mutation returns the server's values show. Compiled by the compiler (compiled-project.ts), on
 * urql's document cache and on Graphcache with the generated `graphql.cache.ts`, React and Preact,
 * counting every request and the rule the request log gives for each query a mutation asks again.
 *
 * By default the page is asked again after a reaction: it holds the issue and reads fields the
 * result does not carry (`Issue.comments`, and on the document cache the groups, which have no key
 * fields). With `refetch: false`, the form a toggle should take, a reaction is one request: the
 * result's values show, and the next ask of the page (`refetch(query)`) shows what else the server
 * holds.
 *
 * Each run is held to what `tactiql print <mutation>` says (`mutationAsks`, from the project compiled
 * for the cache it runs on): per call, a query print says is asked is asked, one it says is not
 * is not, and each rule the log gives is one print names (`printDisagrees`).
 *
 * Two more reads of `reactors`: with two literal sets of arguments (`first: 0`, `first: 10`), a
 * function of the arguments is called for each and the result carries both; with a variable one
 * (`first: $size`), the mutation cannot repeat the read, so the query is asked again once and
 * shows the written value until that answers (with `refetch: false`, it keeps it).
 *
 * GitHub's shapes around a comment (`shapesSdl`): a reaction on a comment in a feed's later page
 * (`startPages(issue, ...)`, page two by `node(id:)`) and on a comment reached through a union's
 * member (the issue's timeline) shows at once, then the server's. Two toggles of one group that
 * overlap with `refetch: false` (add, then remove before the add answers) show the last call's
 * value throughout, whichever answer comes first. Each bar records what it renders (`seen`), so a
 * value that shows for one render between two others fails too.
 *
 * A connection read with arguments (`labels(first: 2)`), an object without key fields, is patched
 * under the response key the page reads it with: its count changes at once, its nodes (which have
 * key fields) stay as the page shows them, and the server's count shows once the mutation returns.
 */
import { rmSync } from 'node:fs';
import { Client, cacheExchange as documentCache, fetchExchange } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { buildSchema, execute, parse } from 'graphql';
import { Window } from 'happy-dom';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { mutationAsks } from '../../compiler/src/index.ts';
import { afterCacheExchange } from '../src/index.ts';
import { requestLog, type RequestEntry } from '../src/testing.ts';
import { build, checked, scratch, viewOf, type Framework } from './compiled-project.ts';
import { until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const sdl = /* GraphQL */ `
  interface Node { id: ID! }
  interface Reactable { id: ID! reactionGroups: [ReactionGroup!] }
  enum ReactionContent { THUMBS_UP HEART }
  type ReactionGroup { content: ReactionContent! viewerHasReacted: Boolean! reactors(first: Int): ReactorConnection! }
  type ReactorConnection { totalCount: Int! }
  type Issue implements Node & Reactable { id: ID! title: String! reactionGroups: [ReactionGroup!] comments: [IssueComment!]! labels(first: Int): LabelConnection! }
  type Label implements Node { id: ID! name: String! }
  type LabelConnection { totalCount: Int! nodes: [Label!]! }
  type AddLabelPayload { issue: Issue }
  type IssueComment implements Node & Reactable { id: ID! body: String! reactionGroups: [ReactionGroup!] }
  type Reaction implements Node { id: ID! content: ReactionContent! }
  type AddReactionPayload { reaction: Reaction subject: Reactable }
  type RemoveReactionPayload { reaction: Reaction subject: Reactable }
  input ReactionInput { subjectId: ID! content: ReactionContent! }
  type Query { issue(id: ID!): Issue }
  type Mutation { addReaction(input: ReactionInput!): AddReactionPayload removeReaction(input: ReactionInput!): RemoveReactionPayload addLabel(issueId: ID!, name: String!): AddLabelPayload }
`;

/**
 * GitHub's shapes around a comment: the issue's comments in pages (`commentPages`, later pages by
 * `node(id:)`), and its timeline, a union of comments and label events.
 */
const shapesSdl = sdl
  .replace(
    'comments: [IssueComment!]!',
    'comments: [IssueComment!]! commentPages(first: Int, after: String): IssueCommentConnection! timeline: [IssueTimelineItem!]!',
  )
  .replace(
    'type Query { issue(id: ID!): Issue }',
    `type Query { issue(id: ID!): Issue node(id: ID!): Node }
  type PageInfo { endCursor: String hasNextPage: Boolean! }
  type IssueCommentConnection { nodes: [IssueComment!]! pageInfo: PageInfo! }
  type LabeledEvent implements Node { id: ID! label: Label! }
  union IssueTimelineItem = IssueComment | LabeledEvent`,
  );

/** The bar: what each subject shows, and its toggle (in `handles`, by the subject's id). */
const bar = (
  reactors: string,
  extra = '',
  options = '',
) => `import { startMutation, type Reactable, type ReactionContent } from './graphql';

export const handles: Record<string, (content: ReactionContent) => Promise<unknown>> = {};
/** What each bar rendered, in order: a value that flashes between two shows here. */
export const seen: string[] = [];
export const calls: unknown[] = [];

export function ReactionBar({ subject${extra ? ', size' : ''} }: { subject: Reactable${extra ? '; size: number' : ''} }) {
  const mutation = startMutation();
  const groups = subject.reactionGroups ?? [];
  const reacted = (content: ReactionContent) => groups.find((g) => g.content === content)?.viewerHasReacted ?? false;
  const count = (content: ReactionContent) => groups.find((g) => g.content === content)?.reactors({ first: 0 }).totalCount ?? 0;
  handles[subject.id] = (content) => {
    if (reacted(content)) {
      return mutation.removeReaction({ input: { subjectId: subject.id, content } }, {
        optimistic: {
          subject: {
            __typename: subject.__typename,
            id: subject.id,
            reactionGroups: groups.map((g) => ({
              content: g.content,
              viewerHasReacted: g.content === content ? false : g.viewerHasReacted,
              reactors: ${reactors.replaceAll('DELTA', '(g.content === content ? -1 : 0)')},
            })),
          },
        }${options},
      });
    }
    return mutation.addReaction({ input: { subjectId: subject.id, content } }, {
      optimistic: {
        subject: {
          __typename: subject.__typename,
          id: subject.id,
          reactionGroups: [
            ...groups.map((g) => g.content === content
              ? { content: g.content, viewerHasReacted: true, reactors: ${reactors.replaceAll('DELTA', '1')} }
              : { content: g.content, viewerHasReacted: g.viewerHasReacted, reactors: ${reactors.replaceAll('DELTA', '0')} }),
            ...(groups.some((g) => g.content === content) ? [] : [{ content, viewerHasReacted: true, reactors: ${reactors.replaceAll('g.reactors({ first: 0 }).totalCount', '0').replaceAll('DELTA', '1')} }]),
          ],
        },
      }${options},
    });
  };
  const shown = (['THUMBS_UP', 'HEART'] as const).map((content) => \`\${content}=\${count(content)}\${reacted(content) ? '*' : ''}\`).join(' ');
  seen.push(\`\${subject.id}: \${shown}\`);
  return <p>{subject.id}: {shown}{${extra || "''"}};</p>;
}
`;

const page = (props = '') => `import { refetch, startQuery } from './graphql';
import { ReactionBar } from './ReactionBar';
export { graphcache } from './graphql.cache';
export { handles, calls, seen } from './ReactionBar';

/** Asks the page again, as a Refresh button would. */
export const refreshes: (() => Promise<unknown>)[] = [];

export function IssuePage({ id${props ? ', size' : ''} }: { id: string${props ? '; size: number' : ''} }) {
  const query = startQuery();
  refreshes[0] = () => refetch(query);
  const issue = query.issue({ id });
  if (!issue) return null;
  return <div><ReactionBar subject={issue}${props} />{issue.comments.map((comment) => <ReactionBar key={comment.id} subject={comment}${props} />)}</div>;
}
`;

/** One value for every set of arguments: the project reads `reactors` with one, `first: 0`. */
const one = bar('{ totalCount: g.reactors({ first: 0 }).totalCount + DELTA }');
/** The same toggle with `refetch: false`: the result patches what shows, and nothing is asked again. */
const kept = bar('{ totalCount: g.reactors({ first: 0 }).totalCount + DELTA }', '', ', refetch: false');
/** Read with `first: 0` and `first: 10` too: a function of the arguments, called for each. */
const two = bar(
  '(args) => (calls.push(args), { totalCount: g.reactors({ first: 0 }).totalCount + DELTA })',
  "' / ' + groups.map((g) => g.reactors({ first: 10 }).totalCount).join('+')",
);
/** Read with `first: size`, a variable: the same value for each (`() => ...`). */
const variable = (options = '') =>
  bar(
    '() => ({ totalCount: g.reactors({ first: 0 }).totalCount + DELTA })',
    "' / ' + groups.map((g) => g.reactors({ first: size }).totalCount).join('+')",
    options,
  );

/** The issue's comments as a feed, one per page: the second comes with `loadMore()`. */
const thread = `import { startPages, type Issue } from './graphql';
import { ReactionBar } from './ReactionBar';

export const more: (() => Promise<unknown>)[] = [];

export function Thread({ issue }: { issue: Issue }) {
  const feed = startPages(
    issue,
    (issue, after: string | null = null) => issue.commentPages({ first: 1, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  more[0] = () => feed.loadMore();
  return <>{feed.pages.flatMap((page) => page.nodes).map((comment) => <ReactionBar key={comment.id} subject={comment} />)}{feed.loading ? 'loading more;' : ''}</>;
}
`;
const threadPage = `import { startQuery } from './graphql';
import { Thread } from './Thread';
export { graphcache } from './graphql.cache';
export { handles, seen } from './ReactionBar';
export { more } from './Thread';

export function IssuePage({ id }: { id: string }) {
  const issue = startQuery().issue({ id });
  return issue ? <div><Thread issue={issue} /></div> : null;
}
`;
/** The timeline: a comment reached through the union's member, beside a label event. */
const timelinePage = `import { startQuery } from './graphql';
import { ReactionBar } from './ReactionBar';
export { graphcache } from './graphql.cache';
export { handles, seen } from './ReactionBar';

export function IssuePage({ id }: { id: string }) {
  const issue = startQuery().issue({ id });
  if (!issue) return null;
  return <div>{issue.timeline.map((item) => item.__typename === 'IssueComment' ? <ReactionBar key={item.id} subject={item} /> : <p key={item.id}>labeled {item.label.name};</p>)}</div>;
}
`;

/** The issue's labels: the first two and the count; `add` writes one more to the count. */
const labels = `import { startMutation, type Issue } from './graphql';

export const adds: ((name: string) => Promise<unknown>)[] = [];

export function Labels({ issue }: { issue: Issue }) {
  const mutation = startMutation();
  const labels = issue.labels({ first: 2 });
  adds[0] = (name) => mutation.addLabel({ issueId: issue.id, name }, { optimistic: { issue: { id: issue.id, labels: { totalCount: labels.totalCount + 1 } } } });
  return <p>{labels.totalCount}: {labels.nodes.map((label) => label.name).join(',')};</p>;
}
`;
const labelPage = `import { startQuery } from './graphql';
import { Labels } from './Labels';
export { graphcache } from './graphql.cache';
export { adds } from './Labels';

export function IssuePage({ id }: { id: string }) {
  const issue = startQuery().issue({ id });
  return issue ? <Labels issue={issue} /> : null;
}
`;

/**
 * The server: an issue with a thumbs-up group (2 reactors), and a comment with none. Each reaction
 * the viewer adds comes with another user's (`crowd`), so the server's count is not the one the
 * optimistic value writes: what shows tells them apart. Every request by operation; while `hold`
 * names an operation, its requests wait until `release()` lets the oldest go.
 */
function createServer(schemaSdl = sdl) {
  const schema = buildSchema(schemaSdl);
  const groups: Record<string, { content: string; count: number; viewer: boolean }[]> = {
    i1: [{ content: 'THUMBS_UP', count: 2, viewer: false }],
    c1: [],
    c2: [],
  };
  const reactable = (id: string, typename: string) => ({
    __typename: typename,
    id,
    reactionGroups: () =>
      groups[id]!.map((group) => ({
        content: group.content,
        viewerHasReacted: group.viewer,
        reactors: () => ({ totalCount: group.count }),
      })),
  });
  const names = ['bug', 'docs'];
  const labelsOf = ({ first }: { first?: number }) => ({
    totalCount: names.length,
    nodes: names.slice(0, first ?? names.length).map((name) => ({ id: `l-${name}`, name })),
  });
  const comment = (id: string) => ({ ...reactable(id, 'IssueComment'), body: id === 'c1' ? 'First' : 'Second' });
  // Pages of the comments by an offset cursor (shapesSdl).
  const commentPages = ({ first, after }: { first?: number; after?: string | null }) => {
    const all = ['c1', 'c2'];
    const start = after ? Number(after) : 0;
    const nodes = all.slice(start, start + (first ?? all.length)).map(comment);
    return {
      nodes,
      pageInfo: { endCursor: String(start + nodes.length), hasNextPage: start + nodes.length < all.length },
    };
  };
  const timeline = () => [comment('c1'), { __typename: 'LabeledEvent', id: 'e1', label: { id: 'l-bug', name: 'bug' } }];
  const issue = () => ({
    ...reactable('i1', 'Issue'),
    title: 'Reactions',
    comments: [comment('c1')],
    labels: labelsOf,
    commentPages,
    timeline,
  });
  // Each label the viewer adds comes with another user's (`crowd`).
  const addLabel = ({ name }: { name: string }) => {
    names.push(name);
    for (let n = 0; n < server.crowd; n++) names.push(`${name}-${n}`);
    return { issue: issue() };
  };
  const react =
    (add: boolean) =>
    ({ input }: { input: { subjectId: string; content: string } }) => {
      const list = groups[input.subjectId]!;
      let group = list.find((each) => each.content === input.content);
      if (!group) list.push((group = { content: input.content, count: 0, viewer: false }));
      if (group.viewer !== add) group.count += add ? 1 + server.crowd : -1;
      group.viewer = add;
      return {
        reaction: { id: `r-${input.subjectId}-${input.content}`, content: input.content },
        subject: reactable(input.subjectId, input.subjectId === 'i1' ? 'Issue' : 'IssueComment'),
      };
    };
  const node = ({ id }: { id: string }) => (id === 'i1' ? issue() : id in groups ? comment(id) : null);
  const rootValue = { issue, node, addReaction: react(true), removeReaction: react(false), addLabel };
  const waiting: (() => void)[] = [];
  const server = {
    /** Another user reacts, with no request from this page. */
    reactsElsewhere: (subjectId: string, content: string) => {
      const list = groups[subjectId]!;
      const group =
        list.find((each) => each.content === content) ??
        (list.push({ content, count: 0, viewer: false }), list.at(-1)!);
      group.count += 1;
    },
    requests: [] as string[],
    /** Requests of operations whose name ends so wait for `release()`. */
    hold: [] as string[],
    /** Other users' reactions that come with each the viewer adds. */
    crowd: 0,
    release: () => waiting.shift()?.(),
    /** Lets the newest held request go first. */
    releaseNewest: () => waiting.pop()?.(),
    /** Run each request when it arrives and hold only its answer: the server's order is the order of the calls. */
    runFirst: false,
    waiting: () => waiting.length,
    fetch: async (_url: unknown, init?: { body?: unknown }): Promise<Response> => {
      const body = JSON.parse(String(init?.body)) as {
        query: string;
        operationName: string;
        variables?: Record<string, unknown>;
      };
      server.requests.push(body.operationName);
      const held = server.hold.some((end) => body.operationName.endsWith(end));
      const run = () => execute({ schema, document: parse(body.query), rootValue, variableValues: body.variables });
      const ran = server.runFirst ? await run() : undefined;
      if (held) await new Promise<void>((resume) => waiting.push(resume));
      const result = ran ?? (await run());
      if (result.errors?.length) throw new Error(result.errors.map((error) => error.message).join('\n'));
      return Response.json(JSON.parse(JSON.stringify(result)));
    },
  };
  return server;
}

const caches = ['document cache', 'Graphcache'] as const;

/** Each project compiled as print sees it on each cache, once for the file. */
const printed = new Map<string, ReturnType<typeof checked>>();
const printOf = (name: string, files: Record<string, string>, cache: (typeof caches)[number], schemaSdl = sdl) => {
  const key = `${name}-${cache === 'Graphcache' ? 'graphcache' : 'document'}`;
  let project = printed.get(key);
  if (!project)
    printed.set(
      key,
      (project = checked(`reactions-print-${key}`, 'react', schemaSdl, files, {
        graphcache: cache === 'Graphcache',
        keys: { ReactionGroup: null },
      })),
    );
  return project;
};

/**
 * Where the log and `tactiql print` disagree, per mutation call of `log` (none: they agree), and
 * what was compared. Print's `yes` is asked, `no` is not, `may` (the data decides) either; each
 * rule a query was asked again by is one print gives it, by base name (`reads Issue.labels(…)`
 * is print's `reads Issue.labels(first:)`: the log sees only the alias), as in
 * print-against-log-scenarios.test.ts. The document cache's rule names a query it leaves alone in
 * the call's `skipped`.
 */
async function printDisagrees(
  name: string,
  files: Record<string, string>,
  cache: (typeof caches)[number],
  log: readonly RequestEntry[],
  schemaSdl = sdl,
) {
  const { operations, queries, rules } = await printOf(name, files, cache, schemaSdl);
  const disagreements: string[] = [];
  const compared: string[] = [];
  const base = (words: string) => words.replace(/ \(.*\)$/, '').replace(/\(.*$/, '');
  for (const call of log.filter((entry) => entry.kind === 'mutation' && entry.outcome === 'network')) {
    const operation = operations.find(
      (each) => each.kind === 'mutation' && each.name.endsWith(`_${call.operation}Mutation`),
    );
    if (!operation) {
      disagreements.push(`${call.operation}: no such mutation in the project`);
      continue;
    }
    const asked = log.filter(
      (entry) =>
        (entry.kind === 'query' || entry.kind === 'page') &&
        entry.reason === 'mutation' &&
        entry.outcome === 'network' &&
        entry.after === call.id,
    );
    const skipped = (call.skipped ?? []).map((skip) => skip.operation);
    for (const verdict of mutationAsks(operation, queries, [], rules.get(operation.name))) {
      const ran = asked.filter((entry) => entry.operation === verdict.query).map((entry) => entry.cause?.rule ?? '-');
      const row = `${call.operation}(${JSON.stringify(call.variables)}) › ${verdict.query}: print ${verdict.asked} [${verdict.why.join('; ')}], log [${ran.join('; ')}]`;
      compared.push(row);
      if (verdict.asked === 'yes' && !ran.length && !(cache === 'document cache' && skipped.includes(verdict.query)))
        disagreements.push(`${row}: print asks, the log does not`);
      if (verdict.asked === 'no' && ran.length) disagreements.push(`${row}: the log asks, print does not`);
      for (const rule of ran)
        if (!verdict.why.some((why) => base(why) === base(rule)))
          disagreements.push(`${row}: print does not give "${rule}"`);
    }
  }
  return { disagreements, compared };
}

async function mount(
  framework: Framework,
  exports: Record<string, any>,
  cache: (typeof caches)[number],
  props: Record<string, unknown> = {},
  schemaSdl = sdl,
) {
  const server = createServer(schemaSdl);
  const exchange = cache === 'Graphcache' ? graphcache({ ...exports.graphcache, logger: () => {} }) : documentCache;
  const client = new Client({
    url: 'http://127.0.0.1:9/graphql',
    exchanges: [exchange, afterCacheExchange(), fetchExchange],
    fetch: server.fetch as never,
    preferGetMethod: false,
  });
  const log = requestLog(client);
  const view = await viewOf(framework, window as never);
  const { Provider, QueryBoundary } = view.bindings;
  view.render(
    view.h(
      Provider,
      { value: client },
      view.h(
        QueryBoundary,
        { pending: 'loading;', fallback: (error: Error) => `failed: ${error.message};` },
        view.h(exports.IssuePage, { id: 'i1', ...props }),
      ),
    ),
  );
  // Every request the log has seen answered but those the server holds, and nothing more on its way a moment later.
  const open = () => log.filter((entry) => !entry.outcome).length - server.waiting();
  const settled = async () => {
    await until(() => expect(open(), JSON.stringify(log, null, 1)).toBe(0));
    await new Promise((resolve) => setTimeout(resolve, 30));
    await until(() => expect(open(), JSON.stringify(log, null, 1)).toBe(0));
  };
  /** Why each query a mutation asked the network again was asked: the rule the log gives. */
  const asked = () =>
    log
      .filter((entry) => entry.kind === 'query' && entry.reason === 'mutation' && entry.outcome === 'network')
      .map((entry) => entry.cause?.rule);
  /** Each query a mutation asked again, the network or Graphcache, with the log's rule. */
  const causes = () =>
    log
      .filter((entry) => entry.kind === 'query' && entry.reason === 'mutation')
      .map((entry) => `${entry.outcome}: ${entry.cause?.rule}`);
  const stop = () => {
    server.hold = [];
    while (server.waiting()) server.release();
    log.stop();
    view.unmount();
  };
  return { server, log, view, settled, asked, causes, stop };
}

describe.each(['react', 'preact'] as const)('%s', (framework) => {
  const projects = new Map<string, Promise<Awaited<ReturnType<typeof build>>>>();
  const project = (name: string, files: Record<string, string>, schemaSdl = sdl) => {
    let built = projects.get(name);
    // With refetch: false, the read with a variable argument keeps the written value: TACTIQL1371 says so.
    if (!built)
      projects.set(
        name,
        (built = build(
          `reactions-${name}`,
          framework,
          schemaSdl,
          files,
          'IssuePage.tsx',
          { graphcache: true, keys: { ReactionGroup: null } },
          ['TACTIQL1371'],
        )),
      );
    return built;
  };

  it.runIf(framework === 'react')(
    "selects the groups whole with reactors(first: 0) under the queries' response key, once on Reactable",
    async () => {
      const { compiled } = await project('one', { 'ReactionBar.tsx': one, 'IssuePage.tsx': page() });
      const add =
        /ReactionBar_addReactionMutation[\s\S]*?"document":"([^"]*)"/.exec(compiled['ReactionBar.tsx']!)?.[1] ?? '';
      expect(add).toMatch(
        /subject \{\\n {6}__typename\\n {6}id\\n {6}reactionGroups \{\\n {8}__typename\\n {8}content\\n {8}reactors_468f3050: reactors\(first: 0\) \{\\n {10}__typename\\n {10}totalCount\\n {8}\}\\n {8}viewerHasReacted/,
      );
      expect(add).not.toContain('... on IssueComment');
    },
    compileLimit(3),
  );

  describe.each(caches)('%s', (cache) => {
    it(
      "shows a toggle at once on the issue and on its comment, a first reaction adding a group, then the server's values",
      async () => {
        const files = { 'ReactionBar.tsx': one, 'IssuePage.tsx': page() };
        const { exports } = await project('one', files);
        const { server, log, view, settled, causes, stop } = await mount(framework, exports, cache);
        try {
          await until(() => expect(view.text()).toBe('i1: THUMBS_UP=2 HEART=0;c1: THUMBS_UP=0 HEART=0;'));
          await settled();
          server.hold = ['Mutation'];
          server.crowd = 1;
          const thumbs = exports.handles.i1('THUMBS_UP');
          const heart = exports.handles.c1('HEART');
          await until(() => expect(server.waiting()).toBe(2));
          // While both run: each shows at once, the comment's first heart as a new group.
          expect(view.text()).toBe('i1: THUMBS_UP=3* HEART=0;c1: THUMBS_UP=0 HEART=1*;');
          // The issue's answers (another user reacted too): its count is the server's, the comment's still the written one.
          server.release();
          await thumbs;
          await settled();
          await until(() => expect(view.text()).toBe('i1: THUMBS_UP=4* HEART=0;c1: THUMBS_UP=0 HEART=1*;'));
          server.release();
          await heart;
          await settled();
          await until(() => expect(view.text()).toBe('i1: THUMBS_UP=4* HEART=0;c1: THUMBS_UP=0 HEART=2*;'));
          // And back, without waiting: shown at once, and it stays.
          server.hold = [];
          const back = exports.handles.i1('THUMBS_UP');
          await until(() => expect(view.text()).toBe('i1: THUMBS_UP=3 HEART=0;c1: THUMBS_UP=0 HEART=2*;'));
          await back;
          await settled();
          await until(() => expect(view.text()).toBe('i1: THUMBS_UP=3 HEART=0;c1: THUMBS_UP=0 HEART=2*;'));
          // The page is asked again after each reaction on the issue: it holds the issue and reads
          // its comments, which the result does not carry. The document cache asks after the
          // comment's too: the page holds a list of comments, and the groups have no key fields.
          // Graphcache answers that one from what it holds.
          expect(server.requests, JSON.stringify(log, null, 1)).toEqual(
            cache === 'document cache'
              ? [
                  'IssuePageQuery',
                  'ReactionBar_addReactionMutation',
                  'ReactionBar_addReactionMutation',
                  'IssuePageQuery',
                  'IssuePageQuery',
                  'ReactionBar_removeReactionMutation',
                  'IssuePageQuery',
                ]
              : [
                  'IssuePageQuery',
                  'ReactionBar_addReactionMutation',
                  'ReactionBar_addReactionMutation',
                  'IssuePageQuery',
                  'ReactionBar_removeReactionMutation',
                  'IssuePageQuery',
                ],
          );
          expect(causes(), JSON.stringify(log, null, 1)).toEqual(
            cache === 'document cache'
              ? ['network: reads Issue.comments[]', 'network: list of IssueComment', 'network: reads Issue.comments[]']
              : [
                  'cache: it can hold Issue, ReactionGroup, ReactorConnection',
                  'network: reads Issue.comments[]',
                  'cache: it can hold IssueComment, ReactionGroup, ReactorConnection',
                  'cache: it can hold Issue, ReactionGroup, ReactorConnection',
                  'network: reads Issue.comments[]',
                ],
          );
          // What `tactiql print` says of each call, against what ran.
          const print = await printDisagrees('one', files, cache, log);
          expect(print.disagreements, print.compared.join('\n')).toEqual([]);
          expect(print.compared.length, JSON.stringify(log, null, 1)).toBeGreaterThan(0);
        } finally {
          stop();
        }
      },
      compileLimit(3),
    );

    it(
      "with refetch: false, a toggle is one request: the result's values show, nothing is asked again, and refetch(query) shows the rest of the server's",
      async () => {
        const files = { 'ReactionBar.tsx': kept, 'IssuePage.tsx': page() };
        const { exports } = await project('kept', files);
        const { server, log, view, settled, causes, stop } = await mount(framework, exports, cache);
        try {
          await until(() => expect(view.text()).toBe('i1: THUMBS_UP=2 HEART=0;c1: THUMBS_UP=0 HEART=0;'));
          await settled();
          server.hold = ['Mutation'];
          server.crowd = 1;
          const thumbs = exports.handles.i1('THUMBS_UP');
          const heart = exports.handles.c1('HEART');
          await until(() => expect(server.waiting()).toBe(2));
          expect(view.text()).toBe('i1: THUMBS_UP=3* HEART=0;c1: THUMBS_UP=0 HEART=1*;');
          server.release();
          await thumbs;
          await settled();
          await until(() => expect(view.text()).toBe('i1: THUMBS_UP=4* HEART=0;c1: THUMBS_UP=0 HEART=1*;'));
          server.release();
          await heart;
          await settled();
          await until(() => expect(view.text()).toBe('i1: THUMBS_UP=4* HEART=0;c1: THUMBS_UP=0 HEART=2*;'));
          server.hold = [];
          const back = exports.handles.i1('THUMBS_UP');
          await until(() => expect(view.text()).toBe('i1: THUMBS_UP=3 HEART=0;c1: THUMBS_UP=0 HEART=2*;'));
          await back;
          await settled();
          await until(() => expect(view.text()).toBe('i1: THUMBS_UP=3 HEART=0;c1: THUMBS_UP=0 HEART=2*;'));
          // One request per reaction, on both caches: no query is asked again.
          expect(server.requests, JSON.stringify(log, null, 1)).toEqual([
            'IssuePageQuery',
            'ReactionBar_addReactionMutation',
            'ReactionBar_addReactionMutation',
            'ReactionBar_removeReactionMutation',
          ]);
          expect(
            causes().filter((cause) => cause.startsWith('network')),
            JSON.stringify(log, null, 1),
          ).toEqual([]);
          // Another user's heart on the comment, which no result carried: the next ask of the page shows it.
          server.reactsElsewhere('c1', 'HEART');
          expect(view.text()).toBe('i1: THUMBS_UP=3 HEART=0;c1: THUMBS_UP=0 HEART=2*;');
          await exports.refreshes[0]();
          await until(() => expect(view.text()).toBe('i1: THUMBS_UP=3 HEART=0;c1: THUMBS_UP=0 HEART=3*;'));
          await settled();
          expect(server.requests.slice(4), JSON.stringify(log, null, 1)).toEqual(['IssuePageQuery']);
          // What `tactiql print` says of each call, against what ran.
          const print = await printDisagrees('kept', files, cache, log);
          expect(print.disagreements, print.compared.join('\n')).toEqual([]);
          expect(print.compared.length, JSON.stringify(log, null, 1)).toBeGreaterThan(0);
        } finally {
          stop();
        }
      },
      compileLimit(3),
    );

    it(
      'calls a function of the arguments for each set the project reads (first: 0, first: 10), and the result carries both',
      async () => {
        const files = { 'ReactionBar.tsx': two, 'IssuePage.tsx': page() };
        const { exports } = await project('two', files);
        const { server, log, view, settled, asked, stop } = await mount(framework, exports, cache);
        try {
          await until(() => expect(view.text()).toBe('i1: THUMBS_UP=2 HEART=0 / 2;c1: THUMBS_UP=0 HEART=0 / ;'));
          await settled();
          server.hold = ['Mutation'];
          server.crowd = 1;
          const thumbs = exports.handles.i1('THUMBS_UP');
          await until(() => expect(server.waiting()).toBe(1));
          expect(view.text()).toBe('i1: THUMBS_UP=3* HEART=0 / 3;c1: THUMBS_UP=0 HEART=0 / ;');
          expect(exports.calls).toEqual(expect.arrayContaining([{ first: 0 }, { first: 10 }]));
          server.release();
          await thumbs;
          await settled();
          // Both reads carried: the server's count under each. The page is asked again once, for the issue's comments.
          await until(() => expect(view.text()).toBe('i1: THUMBS_UP=4* HEART=0 / 4;c1: THUMBS_UP=0 HEART=0 / ;'));
          expect(server.requests, JSON.stringify(log, null, 1)).toEqual([
            'IssuePageQuery',
            'ReactionBar_addReactionMutation',
            'IssuePageQuery',
          ]);
          expect(asked(), JSON.stringify(log, null, 1)).toEqual(['reads Issue.comments[]']);
          // What `tactiql print` says of each call, against what ran.
          const print = await printDisagrees('two', files, cache, log);
          expect(print.disagreements, print.compared.join('\n')).toEqual([]);
          expect(print.compared.length, JSON.stringify(log, null, 1)).toBeGreaterThan(0);
        } finally {
          stop();
        }
      },
      compileLimit(3),
    );

    it.each([
      ['', 1],
      [', refetch: false', 0],
    ] as const)(
      'a read with a variable argument (first: $size)%s: the written value shows there, never the one from before, until the query is asked again',
      async (options, again) => {
        const name = options ? 'variable-kept' : 'variable';
        const files = { 'ReactionBar.tsx': variable(options), 'IssuePage.tsx': page(' size={size}') };
        const { exports } = await project(name, files);
        const { server, log, view, settled, asked, stop } = await mount(framework, exports, cache, { size: 5 });
        try {
          await until(() => expect(view.text()).toBe('i1: THUMBS_UP=2 HEART=0 / 2;c1: THUMBS_UP=0 HEART=0 / ;'));
          await settled();
          server.hold = ['Mutation', 'Query'];
          server.crowd = 1;
          const thumbs = exports.handles.i1('THUMBS_UP');
          await until(() => expect(server.waiting()).toBe(1));
          expect(view.text()).toBe('i1: THUMBS_UP=3* HEART=0 / 3;c1: THUMBS_UP=0 HEART=0 / ;');
          server.release();
          await thumbs;
          // The result carries reactors(first: 0), not reactors(first: $size): the written value stays there.
          await until(() => expect(view.text()).toBe('i1: THUMBS_UP=4* HEART=0 / 3;c1: THUMBS_UP=0 HEART=0 / ;'));
          // With refetch: false, neither the overlay nor the document cache's rule asks.
          const asking = again;
          await until(() => expect(server.waiting(), JSON.stringify(log, null, 1)).toBe(asking));
          server.hold = [];
          while (server.waiting()) server.release();
          await settled();
          await until(() =>
            expect(view.text()).toBe(`i1: THUMBS_UP=4* HEART=0 / ${asking ? 4 : 3};c1: THUMBS_UP=0 HEART=0 / ;`),
          );
          // Asked once, for the read the result does not carry; the rule each cache gives comes first:
          // the document cache's for the groups without key fields, Graphcache's for the issue's comments.
          const rule = cache === 'document cache' ? 'ReactionGroup has no key fields' : 'reads Issue.comments[]';
          expect(server.requests, JSON.stringify(log, null, 1)).toEqual([
            'IssuePageQuery',
            'ReactionBar_addReactionMutation',
            ...Array<string>(asking).fill('IssuePageQuery'),
          ]);
          if (again)
            expect(log.at(-1), JSON.stringify(log, null, 1)).toMatchObject({
              operation: 'IssuePageQuery',
              reason: 'mutation',
              cause: { name: 'addReaction', rule },
            });
          expect(asked(), JSON.stringify(log, null, 1)).toEqual(Array<string>(asking).fill(rule));
          // What `tactiql print` says of each call, against what ran.
          const print = await printDisagrees(name, files, cache, log);
          expect(print.disagreements, print.compared.join('\n')).toEqual([]);
          expect(print.compared.length, JSON.stringify(log, null, 1)).toBeGreaterThan(0);
        } finally {
          stop();
        }
      },
      compileLimit(3),
    );

    it(
      "patches a connection's count under the response key the page reads it with, keeps its nodes, then shows the server's",
      async () => {
        const files = { 'Labels.tsx': labels, 'IssuePage.tsx': labelPage };
        const { exports, compiled } = await project('labels', files);
        const add = /Labels_addLabelMutation[\s\S]*?"document":"([^"]*)"/.exec(compiled['Labels.tsx']!)?.[1] ?? '';
        expect(add).toMatch(/labels_[0-9a-f]{8}: labels\(first: 2\) \{\\n {8}__typename\\n {8}totalCount\\n {6}\}/);
        const { server, log, view, settled, asked, stop } = await mount(framework, exports, cache);
        try {
          await until(() => expect(view.text()).toBe('2: bug,docs;'));
          await settled();
          server.hold = ['Mutation'];
          server.crowd = 1;
          const adding = exports.adds[0]('ui');
          await until(() => expect(server.waiting()).toBe(1));
          expect(view.text()).toBe('3: bug,docs;');
          server.release();
          await adding;
          await settled();
          // Another user's label came too: the server's count. The page is asked again once: the
          // connection has no key fields (document cache), and Graphcache never counts a field with
          // arguments, labels(first: 2), as carried.
          await until(() => expect(view.text()).toBe('4: bug,docs;'));
          expect(server.requests, JSON.stringify(log, null, 1)).toEqual([
            'IssuePageQuery',
            'Labels_addLabelMutation',
            'IssuePageQuery',
          ]);
          expect(asked(), JSON.stringify(log, null, 1)).toEqual([
            cache === 'document cache' ? 'LabelConnection has no key fields' : 'reads Issue.labels(…)',
          ]);
          // What `tactiql print` says of each call, against what ran.
          const print = await printDisagrees('labels', files, cache, log);
          expect(print.disagreements, print.compared.join('\n')).toEqual([]);
          expect(print.compared.length, JSON.stringify(log, null, 1)).toBeGreaterThan(0);
        } finally {
          stop();
        }
      },
      compileLimit(3),
    );

    /** What one bar rendered since `from`, each change once: a value that flashes shows here. */
    const rendered = (seen: readonly string[], id: string, from = 0) =>
      seen
        .slice(from)
        .filter((each) => each.startsWith(`${id}: `))
        .filter((each, index, all) => each !== all[index - 1]);

    it(
      "a reaction on a comment in a feed's later page shows at once, then the server's, with nothing from before in between",
      async () => {
        const files = { 'ReactionBar.tsx': one, 'Thread.tsx': thread, 'IssuePage.tsx': threadPage };
        const { exports } = await project('thread', files, shapesSdl);
        const { server, log, view, settled, stop } = await mount(framework, exports, cache, {}, shapesSdl);
        try {
          await until(() => expect(view.text()).toBe('c1: THUMBS_UP=0 HEART=0;'));
          await settled();
          await exports.more[0]();
          await until(() => expect(view.text()).toBe('c1: THUMBS_UP=0 HEART=0;c2: THUMBS_UP=0 HEART=0;'));
          await settled();
          const before = server.requests.length;
          const from = exports.seen.length;
          server.hold = ['Mutation'];
          server.crowd = 1;
          const heart = exports.handles.c2('HEART');
          await until(() => expect(server.waiting()).toBe(1));
          expect(view.text()).toBe('c1: THUMBS_UP=0 HEART=0;c2: THUMBS_UP=0 HEART=1*;');
          server.release();
          await heart;
          await settled();
          await until(() => expect(view.text()).toBe('c1: THUMBS_UP=0 HEART=0;c2: THUMBS_UP=0 HEART=2*;'));
          expect(rendered(exports.seen, 'c2', from), JSON.stringify(log, null, 1)).toEqual([
            'c2: THUMBS_UP=0 HEART=1*',
            'c2: THUMBS_UP=0 HEART=2*',
          ]);
          // The document cache asks both pages again (page one comes with the issue's query): the page holds a list of comments.
          expect(server.requests.slice(before), JSON.stringify(log, null, 1)).toEqual([
            'ReactionBar_addReactionMutation',
            ...(cache === 'document cache' ? ['Thread_feedPagesQuery', 'IssuePageQuery'] : []),
          ]);
          expect(
            log
              .filter((entry) => entry.reason === 'mutation' && entry.outcome === 'network')
              .map((entry) => `${entry.operation}: ${entry.cause?.rule}`),
            JSON.stringify(log, null, 1),
          ).toEqual(
            cache === 'document cache'
              ? ['Thread_feedPagesQuery: list of IssueComment', 'IssuePageQuery: list of IssueComment']
              : [],
          );
          const print = await printDisagrees('thread', files, cache, log, shapesSdl);
          expect(print.disagreements, print.compared.join('\n')).toEqual([]);
        } finally {
          stop();
        }
      },
      compileLimit(3),
    );

    it(
      "a reaction on a comment reached through a union's member (the timeline) shows at once, then the server's",
      async () => {
        const files = { 'ReactionBar.tsx': one, 'IssuePage.tsx': timelinePage };
        const { exports } = await project('timeline', files, shapesSdl);
        const { server, log, view, settled, asked, stop } = await mount(framework, exports, cache, {}, shapesSdl);
        try {
          await until(() => expect(view.text()).toBe('c1: THUMBS_UP=0 HEART=0;labeled bug;'));
          await settled();
          const from = exports.seen.length;
          server.hold = ['Mutation'];
          server.crowd = 1;
          const heart = exports.handles.c1('HEART');
          await until(() => expect(server.waiting()).toBe(1));
          expect(view.text()).toBe('c1: THUMBS_UP=0 HEART=1*;labeled bug;');
          server.release();
          await heart;
          await settled();
          await until(() => expect(view.text()).toBe('c1: THUMBS_UP=0 HEART=2*;labeled bug;'));
          expect(rendered(exports.seen, 'c1', from), JSON.stringify(log, null, 1)).toEqual([
            'c1: THUMBS_UP=0 HEART=1*',
            'c1: THUMBS_UP=0 HEART=2*',
          ]);
          // The document cache asks the page again, as for a comment in a plain list: the page holds a list of comments.
          expect(server.requests, JSON.stringify(log, null, 1)).toEqual([
            'IssuePageQuery',
            'ReactionBar_addReactionMutation',
            ...(cache === 'document cache' ? ['IssuePageQuery'] : []),
          ]);
          expect(asked(), JSON.stringify(log, null, 1)).toEqual(
            cache === 'document cache' ? ['list of IssueComment'] : [],
          );
          const print = await printDisagrees('timeline', files, cache, log, shapesSdl);
          expect(print.disagreements, print.compared.join('\n')).toEqual([]);
        } finally {
          stop();
        }
      },
      compileLimit(3),
    );

    it.each([
      ['in order', 'release'],
      ['the newest first', 'releaseNewest'],
    ] as const)(
      "with refetch: false, two overlapping toggles of one group answered %s: the last call's value shows throughout and stays",
      async (_order, release) => {
        const files = { 'ReactionBar.tsx': kept, 'IssuePage.tsx': page() };
        const { exports } = await project('kept', files);
        const { server, log, view, settled, stop } = await mount(framework, exports, cache);
        try {
          await until(() => expect(view.text()).toBe('i1: THUMBS_UP=2 HEART=0;c1: THUMBS_UP=0 HEART=0;'));
          await settled();
          const from = exports.seen.length;
          // The server runs each call when it comes (add, then remove) and holds its answer.
          server.runFirst = true;
          server.hold = ['Mutation'];
          const add = exports.handles.i1('THUMBS_UP');
          await until(() => expect(view.text()).toBe('i1: THUMBS_UP=3* HEART=0;c1: THUMBS_UP=0 HEART=0;'));
          const remove = exports.handles.i1('THUMBS_UP');
          await until(() => expect(view.text()).toBe('i1: THUMBS_UP=2 HEART=0;c1: THUMBS_UP=0 HEART=0;'));
          await until(() => expect(server.waiting()).toBe(2));
          server[release]();
          await settled();
          await until(() =>
            expect(view.text(), JSON.stringify(log, null, 1)).toBe('i1: THUMBS_UP=2 HEART=0;c1: THUMBS_UP=0 HEART=0;'),
          );
          server[release]();
          await Promise.all([add, remove]);
          await settled();
          await until(() =>
            expect(view.text(), JSON.stringify(log, null, 1)).toBe('i1: THUMBS_UP=2 HEART=0;c1: THUMBS_UP=0 HEART=0;'),
          );
          expect(rendered(exports.seen, 'i1', from), JSON.stringify(log, null, 1)).toEqual([
            'i1: THUMBS_UP=3* HEART=0',
            'i1: THUMBS_UP=2 HEART=0',
          ]);
          expect(server.requests, JSON.stringify(log, null, 1)).toEqual([
            'IssuePageQuery',
            'ReactionBar_addReactionMutation',
            'ReactionBar_removeReactionMutation',
          ]);
        } finally {
          stop();
        }
      },
      compileLimit(3),
    );
  });
});
