/**
 * Helpers generic in the data that take it inside a structure of theirs (Relay's `extractNodes(connection)`): what they
 * return is the data, what they read of it is fetched, and what they let out of sight is an error.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName } from '../src/index.ts';
import { outcomesOf, type Program } from './small-programs.ts';

const TYPES = `type Edges<T> = ReadonlyArray<{ readonly node?: T | null | undefined } | null | undefined>;
type Page<T> = { readonly edges?: Edges<T> | null | undefined } | undefined | null;
declare const log: (value: unknown) => void;
`;
/** A helper `nodesOf(page)` with `body`, and a page that reads the text of what it returns. */
const nodes = (body: string, comes: string, before = ''): Program => ({
  before: `${TYPES}${before}function nodesOf<T>(page: Page<T>) { ${body} }`,
  body: 'return <>{nodesOf(query.page)?.map((todo) => todo?.text)}</>;',
  comes,
});
const TEXT = 'page{edges{node{text}}}';
const BOTH = 'page{edges{node{done text}}}';

const FOLLOWED: Record<string, Program> = {
  "Relay's extractNodes": {
    before: `${TYPES}function extractNodes<Node extends object, T = Node>(page: Page<Node>, mapper?: (node: Node) => T): T[] {
  return page?.edges?.map((edge) => (mapper ? (mapper(edge?.node!) as any) : edge?.node!)) ?? [];
}`,
    body: 'return <>{extractNodes(query.page).map((todo) => todo.text)}{extractNodes(query.page, (todo) => String(todo.done))}</>;',
    comes: BOTH,
  },
  'a loop that fills a list': nodes(
    'const out: T[] = []; for (const edge of page?.edges ?? []) if (edge?.node) out.push(edge.node); return out;',
    TEXT,
  ),
  'a flatMap': nodes('return page?.edges?.flatMap((edge) => (edge?.node ? [edge.node] : []));', TEXT),
  'a filter with a predicate': nodes(
    'return (page?.edges ?? []).map((edge) => edge?.node).filter((node): node is T => !!node);',
    TEXT,
  ),
  'a reduce': nodes(
    'return (page?.edges ?? []).reduce<T[]>((all, edge) => { if (edge?.node) all.push(edge.node); return all; }, []);',
    TEXT,
  ),
  'the list of the structures': {
    before: `${TYPES}function nodesOf<T>(edges: Edges<T> | null | undefined): T[] { return (edges ?? []).map((edge) => edge?.node!); }`,
    body: 'return <>{nodesOf(query.page?.edges).map((todo) => todo.text)}</>;',
    comes: TEXT,
  },
  'one of them': {
    before: `${TYPES}function firstOf<T>(page: Page<T>) { return page?.edges?.[0]?.node; }`,
    body: 'return <>{firstOf(query.page)?.text}</>;',
    comes: TEXT,
  },
  'a row function by name': {
    before: `${TYPES}function rows<T, Row>(page: Page<T>, row: (node: T) => Row) { return page?.edges?.map((edge) => edge?.node && row(edge.node)); }
const line = (todo: Todo) => todo.text + String(todo.done);`,
    body: 'return <>{rows(query.page, line)}</>;',
    comes: BOTH,
  },
  'a row function written there': {
    before: `${TYPES}function rows<T, Row>(page: Page<T>, row: (node: T) => Row) { return page?.edges?.map((edge) => edge?.node && row(edge.node)); }`,
    body: 'return <>{rows(query.page, (todo) => todo.author?.name)}</>;',
    comes: 'page{edges{node{author{name}}}}',
  },
  'an intersection beside a row function': {
    before: `${TYPES}function rows<T, Row>(page: ({ total: number } & { edges: Edges<T> | null }) | null | undefined, row: (node: T) => Row) {
  if (!page) return page;
  const { total, edges } = page;
  return { total, rows: edges?.map((edge) => edge?.node && row(edge.node)) };
}`,
    body: 'return <>{rows(query.page, (todo) => todo.text)?.rows}</>;',
    comes: 'page{edges{node{text}} total}',
  },
  // What the body reads of the data itself: selected.
  'a cast read of each': nodes(
    'return page?.edges?.map((edge) => { log((edge?.node as any)?.done); return edge?.node; });',
    BOTH,
  ),
  'a read of one narrowed by a check': nodes(
    'const out: T[] = []; for (const edge of page?.edges ?? []) if (edge?.node) { log((edge.node as unknown as { done: boolean }).done); out.push(edge.node); } return out;',
    BOTH,
  ),
  'a read by a key': nodes(
    "return page?.edges?.map((edge) => { log(edge?.node?.['done' as keyof T]); return edge?.node; });",
    BOTH,
  ),
  'a read in a function it hands the structure on to': nodes(
    'return inner(page?.edges);',
    BOTH,
    'function inner<U>(edges: Edges<U> | null | undefined) { return edges?.map((edge) => { log((edge?.node as any)?.done); return edge?.node; }); }\n',
  ),
  'a cast read beside the data': nodes(
    'log((page as any)?.total); return page?.edges?.map((edge) => edge?.node);',
    'page{edges{node{text}} total}',
  ),
};

/** What a helper puts beside the data of the structure: from elsewhere, so a read of the result is not only of this query. */
const ELSEWHERE: Record<string, string> = {
  "a pattern's default": 'const { edges = kept as Edges<T> } = page ?? {}; return edges?.map((edge) => edge?.node);',
  'another structure': 'return (page?.edges ?? (kept as Edges<T>)).map((edge) => edge?.node);',
  'another item': 'return page?.edges?.map((edge) => edge?.node ?? (kept as T));',
  'an untyped value':
    'const more: Edges<T> = JSON.parse(text); return [...(page?.edges ?? []), ...more].map((edge) => edge?.node);',
  'a variable set again':
    'let edges = page?.edges; if (!edges) edges = JSON.parse(text); return edges!.map((edge) => edge?.node);',
  'a function written there':
    'const more = (): Edges<T> => JSON.parse(text); return [...(page?.edges ?? []), ...more()].map((edge) => edge?.node);',
};
const KEPT = 'declare const kept: unknown;\ndeclare const text: string;\n';

/** What the body does before it returns the nodes, and the error of the call. */
const LOST: Record<string, [string, string]> = {
  'JSON.stringify of each': ['page?.edges?.forEach((edge) => log(JSON.stringify(edge?.node)));', 'TACTIQL1351'],
  'JSON.stringify of the structure': ['log(JSON.stringify(page));', 'TACTIQL1007'],
  'the structure to a function typed to take anything': ['log(page);', 'TACTIQL1007'],
  'each to a function typed to take anything': ['page?.edges?.forEach((edge) => log(edge?.node));', 'TACTIQL1352'],
  'the keys of each': ['page?.edges?.forEach((edge) => log(Object.keys(edge?.node as object)));', 'TACTIQL1351'],
  'the structure cast': ['const all = page as any; const one = all.edges[0].node; log(one.done);', 'TACTIQL1007'],
  'an item of it cast': [
    'for (const edge of page?.edges ?? []) log((edge as { node: { done: boolean } }).node.done);',
    'TACTIQL1007',
  ],
  'a callback that types it any': ['page?.edges?.forEach((edge: any) => log(edge.node.done));', 'TACTIQL1007'],
  'the structure kept outside': ['kept.push(page);', 'TACTIQL1007'],
  'each kept outside': ['page?.edges?.forEach((edge) => kept.push(edge?.node));', 'TACTIQL1007'],
};
const ERRORS: Record<string, Program> = {
  ...Object.fromEntries(
    Object.entries(LOST).map(([name, [body, comes]]) => [
      name,
      nodes(`${body} return page?.edges?.map((edge) => edge?.node);`, comes, 'const kept: unknown[] = [];\n'),
    ]),
  ),
  'the data returned as any': {
    before: `${TYPES}function nodesOf<T>(page: Page<T>): any { return page?.edges?.map((edge) => edge?.node); }`,
    body: 'return <>{nodesOf(query.page)[0].text}</>;',
    comes: 'TACTIQL1007',
  },
  // Which of the two runs decides where the row function's data is.
  'one of two helpers beside a row function': {
    before: `${TYPES}type Two<T> = { last?: { node?: T | null } | null; edges?: Edges<T> | null } | null | undefined;
function rows<T, Row>(page: Two<T>, row: (node: T) => Row) { return page?.edges?.map((edge) => edge?.node && row(edge.node)); }
function last<T, Row>(page: Two<T>, row: (node: T) => Row) { return page?.last?.node && [row(page.last.node)]; }`,
    body: 'return <>{(flag ? rows : last)({ last: { node: first }, edges: [] }, (todo) => todo.done)}</>;',
    comes: 'TACTIQL1018',
  },
};

const BESIDE: Record<string, Program> = {
  ...Object.fromEntries(Object.entries(ELSEWHERE).map(([name, body]) => [name, nodes(body, 'TACTIQL1001', KEPT)])),
  "the parameter's default": {
    before: `${TYPES}${KEPT}function nodesOf<T>(page: Page<T> = kept as Page<T>) { return page?.edges?.map((edge) => edge?.node); }`,
    body: 'return <>{nodesOf(query.page ?? undefined)?.map((todo) => todo?.text)}</>;',
    comes: 'TACTIQL1001',
  },
  'an empty default': nodes(
    'const { edges = [] } = page ?? {}; return (edges ?? []).map((edge) => edge?.node ?? null);',
    TEXT,
  ),
  'a copy filled further': nodes(
    'const all = [...(page?.edges ?? [])]; all.push(all[0]); return all.map((edge) => edge?.node);',
    TEXT,
  ),
};

describe.each<BackendName>(['typescript', 'tsrs'])('a generic helper given a structure of data, on %s', (backend) => {
  let outcomes: Map<string, string>;
  beforeAll(async () => {
    outcomes = await outcomesOf({ ...FOLLOWED, ...ERRORS, ...BESIDE }, backend);
  }, compileLimit(6));

  it.each(Object.entries(FOLLOWED))('%s: the query has what it reads', (name, { comes }) => {
    expect(outcomes.get(name)).toBe(comes);
  });
  it.each(Object.entries(BESIDE))('beside the data, %s', (name, { comes }) => {
    expect(outcomes.get(name)).toBe(comes);
  });
  it.each(Object.entries(ERRORS))('%s: an error', (name, { comes }) => {
    expect(outcomes.get(name)).toBe(comes);
  });
});
