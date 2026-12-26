/**
 * Response keys of their own for fields one key cannot hold (own-names.ts): the document GraphQL accepts, the same text
 * but for those keys, and the runtime's way back (names.ts), which gives each object the fields the code selected on it.
 */
import {
  buildSchema,
  graphqlSync,
  Kind,
  parse,
  validate,
  type FragmentDefinitionNode,
  type SelectionSetNode,
} from 'graphql';
import { describe, expect, it } from 'vitest';
import { ownNames } from '../src/link/own-names.ts';
import { features } from '../../runtime/src/features.ts';
import { installNames } from '../../runtime/src/names.ts';

const schema = buildSchema(`
type Query { feed: [Entry!]! any: Any one: Run }
interface Entry { id: ID! name: String owner: Owner links: [Link] }
union Any = Run | Backfill | Link
union Owner = User | Team
type Run implements Entry { id: ID! name: String! owner: Owner! links: [Link!]! status: Int! next: Entry extra: [Any!]! }
type Backfill implements Entry { id: ID! name: String owner: Owner links: [Link] status: String! next: Entry! extra: Any }
type Link { id: ID! name: Int! status: [String!] next: Link }
type User { id: ID! name: String! size: Int links: [Link!] }
type Team { id: ID! name: String size: Int! links: [Link!]! }
`);

const link = { __typename: 'Link', id: 'l', name: 7, status: ['up'], next: null };
const user = { __typename: 'User', id: 'u', name: 'ada', size: null, links: [link] };
const team = { __typename: 'Team', id: 't', name: null, size: 3, links: [link, link] };
const last = {
  __typename: 'Backfill',
  id: 'b0',
  name: null,
  owner: null,
  links: null,
  status: 'idle',
  extra: null,
  next: null as unknown,
};
const run = {
  __typename: 'Run',
  id: 'r',
  name: 'nightly',
  owner: user,
  links: [link],
  status: 1,
  next: last,
  extra: [link, last],
};
const backfill = {
  __typename: 'Backfill',
  id: 'b',
  name: 'all',
  owner: team,
  links: [null, link],
  status: 'busy',
  next: run,
  extra: run,
};
last.next = backfill;
const rootValue = { __typename: 'Query', feed: [run, backfill], any: backfill, one: run };

const KINDS: Record<string, readonly string[]> = {
  Entry: ['Entry', 'Run', 'Backfill'],
  Any: ['Any', 'Run', 'Backfill', 'Link'],
  Owner: ['Owner', 'User', 'Team'],
};
const FIELDS: Record<string, Record<string, string | undefined>> = {
  Query: { feed: 'Entry', any: 'Any', one: 'Run' },
  Entry: { id: undefined, name: undefined, owner: 'Owner', links: 'Link' },
  Run: {
    id: undefined,
    name: undefined,
    owner: 'Owner',
    links: 'Link',
    status: undefined,
    next: 'Entry',
    extra: 'Any',
  },
  Backfill: {
    id: undefined,
    name: undefined,
    owner: 'Owner',
    links: 'Link',
    status: undefined,
    next: 'Entry',
    extra: 'Any',
  },
  Link: { id: undefined, name: undefined, status: undefined, next: 'Link' },
  User: { id: undefined, name: undefined, size: undefined, links: 'Link' },
  Team: { id: undefined, name: undefined, size: undefined, links: 'Link' },
  Any: {},
  Owner: {},
};

/** What the code reads: each object with the fields the document selects on its type, by the names it writes. */
function read(document: string): unknown {
  const parsed = parse(document);
  const fragments = new Map(
    parsed.definitions.flatMap((each) =>
      each.kind === Kind.FRAGMENT_DEFINITION ? [[each.name.value, each] as [string, FragmentDefinitionNode]] : [],
    ),
  );
  const is = (type: string, on: string) => type === on || !!KINDS[on]?.includes(type);
  const project = (value: any, sets: readonly SelectionSetNode[]): unknown => {
    if (value === null || value === undefined) return null;
    if (Array.isArray(value)) return value.map((item) => project(item, sets));
    if (!sets.length) return value;
    const below = new Map<string, SelectionSetNode[]>();
    const collect = (set: SelectionSetNode) => {
      for (const selection of set.selections) {
        if (selection.kind === Kind.FIELD) {
          const key = selection.name.value;
          below.set(key, [...(below.get(key) ?? []), ...(selection.selectionSet ? [selection.selectionSet] : [])]);
        } else {
          const on = selection.kind === Kind.INLINE_FRAGMENT ? selection : fragments.get(selection.name.value)!;
          if (is(value.__typename, on.typeCondition!.name.value)) collect(on.selectionSet);
        }
      }
    };
    sets.forEach(collect);
    return Object.fromEntries([...below].map(([key, inner]) => [key, project(value[key], inner)]));
  };
  return project(
    rootValue,
    parsed.definitions.flatMap((each) => (each.kind === Kind.OPERATION_DEFINITION ? [each.selectionSet] : [])),
  );
}

function restored(document: string, names: Readonly<Record<string, string>>): unknown {
  installNames();
  const result = graphqlSync({ schema, source: document, rootValue }) as any;
  expect(result.errors).toBeUndefined();
  features.names!(names, result);
  return result.data;
}

describe('a response key of its own for a field one key cannot hold', () => {
  it('is given where shapes differ, and nothing else of the text changes', () => {
    const document = `query Q {
  feed {
    __typename
    id
    name
    ...Row
    ... on Backfill {
      status
      extra { ... on Run { id } }
    }
  }
}

fragment Row on Run {
  name
  status
  extra { ... on Link { status } }
}
`;
    const named = ownNames(schema, parse(document), document)!;
    expect(Object.values(named.names).sort()).toEqual(['extra', 'name', 'status']);
    expect(validate(schema, parse(named.document))).toEqual([]);
    let text = named.document;
    for (const key of Object.keys(named.names)) text = text.replaceAll(`${key}: `, '');
    expect(text).toBe(document);
    // The interface's own field, and the first type's, keep their names.
    expect(named.document).toMatch(/__typename\n    id\n    name\n/);
    expect(named.document).toMatch(/on Backfill \{\n      status\n      extra \{/);
  });

  it('is none for a document whose keys have one shape each', () => {
    const document = 'query Q { feed { id ... on Run { status } ... on Backfill { id } } }';
    expect(ownNames(schema, parse(document), document)).toBeUndefined();
  });

  it('makes any selection of those types valid, and gives back what it selects', () => {
    let seed = 1;
    const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
    let renamed = 0;
    for (let round = 0; round < 400; round++) {
      const fragments: string[] = [];
      const set = (type: string, depth: number): string => {
        const fields = Object.entries(FIELDS[type]!);
        const out = ['__typename'];
        for (let count = 1 + random(4); count > 0 && fields.length; count--) {
          const [name, of] = fields[random(fields.length)]!;
          if (!of) out.push(name);
          else if (depth > 0) out.push(`${name} ${set(of, depth - 1)}`);
        }
        for (const on of (KINDS[type] ?? []).slice(1)) {
          if (!random(3)) continue;
          const inner = set(on, depth);
          if (random(2)) out.push(`... on ${on} ${inner}`);
          else {
            const name = `F${fragments.length}`;
            fragments.push(`fragment ${name} on ${on} ${inner}`);
            out.push(`...${name}`);
          }
        }
        return `{ ${out.join(' ')} }`;
      };
      const document = [`query Q ${set('Query', 3)}`, ...fragments].join('\n');
      const errors = validate(schema, parse(document));
      const named = ownNames(schema, parse(document), document);
      expect(!!named, document).toBe(errors.length > 0);
      if (named) renamed++;
      expect(validate(schema, parse(named?.document ?? document)), document).toEqual([]);
      expect(restored(named?.document ?? document, named?.names ?? {}), document).toEqual(read(document));
    }
    expect(renamed).toBeGreaterThan(100);
  });
});
