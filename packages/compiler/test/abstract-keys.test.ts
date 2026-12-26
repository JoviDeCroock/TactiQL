/**
 * Keys under interfaces and unions, and the config's `keys`. GitHub's `Actor` declares no `id`:
 * an issue's author is selected with `id` only in the `... on User` the code narrowed to, so a
 * Bot author came back without a key and Graphcache stored it inside the issue. Now every type
 * an abstract selection can be gets its key fields, on an interface that declares them where
 * one covers the types (`... on Node { id }`), else one fragment per type; and a type's key
 * fields can be set per type (`keys: { Repository: ['nameWithOwner'] }`), or none (`null`).
 * The schema has GitHub's shape, small; Graphcache on it is in the runtime's tests.
 */
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, generatedFiles, resolveConfig, SchemaModel } from '../src/index.ts';
import { refetchProblem } from '../src/schema/schema.ts';
import { runtimeStub } from './projectRuntime.ts';

const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'app');

const ACTOR_SDL = `
interface Node { id: ID! }
interface Actor { login: String! }
type User implements Node & Actor { id: ID! login: String! name: String }
type Bot implements Node & Actor { id: ID! login: String! }
type Organization implements Node & Actor { id: ID! login: String! }
"No id: an object with no key."
type Mannequin implements Actor { login: String! email: String }
"No id, but a field of type ID: likely a key the config does not name."
type Team { slug: String! name: String teamId: ID }
union Assignee = User | Bot | Team
type Issue implements Node { id: ID! title: String! author: Actor }
type Repository implements Node { id: ID! name: String! nameWithOwner: String! owner: Actor! issue(number: Int!): Issue assignees: [Assignee!]! }
type Query { node(id: ID!): Node repository(owner: String!, name: String!): Repository }
`;

const files: Record<string, string> = {
  'IssueAuthor.tsx': `import { startQuery } from './graphql';

export function IssueAuthor({ owner, name }: { owner: string; name: string }) {
  const repository = startQuery().repository({ owner, name });
  const issue = repository?.issue({ number: 1 });
  const author = issue?.author;
  return (
    <p>
      {issue?.title} by {author?.login}
      {author?.__typename === 'User' ? author.name : null}
      {repository?.assignees.length}
    </p>
  );
}
`,
  'BotCard.tsx': `import { startQuery, type Bot } from './graphql';

export function BotCard({ bot }: { bot: Bot }) {
  const again = startQuery(bot);
  return <p>{again.login}</p>;
}
`,
};

/** Seconds alone on a quiet machine: two compilers' cold starts on a small project. */
const COLD_START = compileLimit(6);

const scratch: string[] = [];
function project(): string {
  const root = mkdtempSync(join(tmpdir(), 'tactiql-abstract-keys-'));
  scratch.push(root);
  mkdirSync(join(root, 'src'));
  copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
  copyFileSync(join(fixture, 'tsconfig.json'), join(root, 'tsconfig.json'));
  writeFileSync(join(root, 'schema.graphql'), ACTOR_SDL);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, 'src', name), text);
  return root;
}
afterAll(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** The generated `graphcache` options, run. */
async function graphcacheOf(
  config: Parameters<typeof resolveConfig>[0],
): Promise<{ keys: Record<string, (data: Record<string, unknown>) => string | null> }> {
  const code = generatedFiles(resolveConfig(config)).find((file) => file.path.endsWith('graphql.cache.ts'))!.code;
  return (await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(code)).toString('base64')}`))
    .graphcache;
}

describe('keys under an interface or union', () => {
  let root: string;
  let compiler: Compiler;
  beforeAll(async () => {
    root = project();
    compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend: 'typescript' }));
  }, COLD_START);
  afterAll(() => compiler?.close());

  it("selects each type's key: on Node for the Actors and Assignees that have one, the User the code narrowed to with its own", () => {
    const result = compiler.transform(join(root, 'src', 'IssueAuthor.tsx'))!;
    expect(result.diagnostics.filter((diagnostic) => diagnostic.severity === 'error')).toEqual([]);
    expect(result.operations[0]!.document).toMatchInlineSnapshot(`
      "query IssueAuthorQuery($owner: String!, $name: String!) {
        repository_de6574b2: repository(name: $name, owner: $owner) {
          __typename
          assignees {
            __typename
            ... on Node {
              __typename
              id
            }
          }
          id
          issue_b907ae30: issue(number: 1) {
            __typename
            author {
              __typename
              login
              ... on Node {
                __typename
                id
              }
              ... on User {
                __typename
                id
                name
              }
            }
            id
            title
          }
        }
      }
      "
    `);
  });

  it(
    'notes the selected types without a key once, in a project with Graphcache',
    async () => {
      const { operations } = compiler.check();
      // Without Graphcache: no note (the document cache stores no object by its key).
      expect(compiler.keylessNote(operations)).toBeUndefined();
      const withGraphcache = await Compiler.create(
        resolveConfig({ root, schema: 'schema.graphql', backend: 'typescript', graphcache: true }),
      );
      try {
        expect(withGraphcache.keylessNote(operations)).toBe(
          'Mannequin, Team have no key (no id, and no keys in the config): Graphcache keeps each inside the object that holds it, and ' +
            'startQuery(object) cannot read one again. Two ways to end this note: where a field tells the objects of a type apart from every ' +
            'other one of its type anywhere in the data (not only from those beside it in the object that holds it), give the type that key, ' +
            "keys: { Mannequin: ['<field>'] }; where they are embedded on purpose, set embedKeyless: true in the config, which ends it for every " +
            'type without a field of type ID. Not Team (teamId): a field of type ID is likely its key; give it the one that tells its objects ' +
            "apart from every other one of its type anywhere in the data, keys: { Team: ['teamId'] }, or say it has none, keys: { Team: null }.",
        );
        // A mutation's result or a subscription's event is written under it, never read again by a key: only queries count.
        expect(
          withGraphcache.keylessNote(operations.map((operation) => ({ ...operation, kind: 'mutation' as const }))),
        ).toBeUndefined();
        expect(
          withGraphcache.keylessNote(operations.map((operation) => ({ ...operation, kind: 'subscription' as const }))),
        ).toBeUndefined();
      } finally {
        withGraphcache.close();
      }
    },
    COLD_START,
  );

  it(
    'with embedKeyless, names only a type with a field of type ID, which the option leaves to the config',
    async () => {
      const embedded = await Compiler.create(
        resolveConfig({ root, schema: 'schema.graphql', backend: 'typescript', graphcache: true, embedKeyless: true }),
      );
      try {
        const { operations } = embedded.check();
        expect(embedded.keylessNote(operations)).toBe(
          'Team (teamId) has no key (no id, and no keys in the config), and embedKeyless leaves it to you: a field of type ID is likely its key; ' +
            "give it the one that tells its objects apart from every other one of its type anywhere in the data, keys: { Team: ['teamId'] }, or " +
            'say it has none, keys: { Team: null }.',
        );
      } finally {
        embedded.close();
      }
      const settled = await Compiler.create(
        resolveConfig({
          root,
          schema: 'schema.graphql',
          backend: 'typescript',
          graphcache: true,
          embedKeyless: true,
          keys: { Team: null },
        }),
      );
      try {
        expect(settled.keylessNote(settled.check().operations)).toBeUndefined();
      } finally {
        settled.close();
      }
      expect(() => resolveConfig({ root, schema: 'schema.graphql', embedKeyless: 'yes' as never })).toThrow(
        'tactiql: "embedKeyless" is "yes". It is true when the types without key fields are embedded on purpose, else false (the default).',
      );
    },
    COLD_START,
  );

  it('groups the types by an interface that declares their key fields, when every type of the selection with it has them', () => {
    expect(compiler.keyFragmentsOf('Actor')).toEqual([
      { on: 'Node', keys: ['id'], types: ['Bot', 'Organization', 'User'] },
    ]);
    expect(compiler.keyFragmentsOf('Assignee')).toEqual([{ on: 'Node', keys: ['id'], types: ['Bot', 'User'] }]);
    // Node declares id: what it selects covers every type it can be.
    expect(compiler.keyFragmentsOf('Node')).toEqual([]);
    expect(compiler.keyFragmentsOf('User')).toEqual([]);
  });
});

describe("the config's keys", () => {
  let root: string;
  let compiler: Compiler;
  const keys = { Organization: ['login'], Bot: null, Repository: ['nameWithOwner'] };
  beforeAll(async () => {
    root = project();
    compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend: 'typescript', keys }));
  }, COLD_START);
  afterAll(() => compiler?.close());

  it('selects the key fields it names, none for a type set to null, and one fragment per type where no interface fits them all', () => {
    const result = compiler.transform(join(root, 'src', 'IssueAuthor.tsx'))!;
    expect(result.operations[0]!.document).toMatchInlineSnapshot(`
      "query IssueAuthorQuery($owner: String!, $name: String!) {
        repository_de6574b2: repository(name: $name, owner: $owner) {
          __typename
          assignees {
            __typename
            ... on User {
              __typename
              id
            }
          }
          issue_b907ae30: issue(number: 1) {
            __typename
            author {
              __typename
              login
              ... on User {
                __typename
                id
                name
              }
            }
            id
            title
          }
          nameWithOwner
        }
      }
      "
    `);
    expect(compiler.keyFragmentsOf('Actor')).toEqual([
      { on: 'Organization', keys: ['login'], types: ['Organization'] },
      { on: 'User', keys: ['id'], types: ['User'] },
    ]);
  });

  it(
    'a type set to null still shares the interface its siblings are keyed through: its id is an extra field, not a key',
    async () => {
      const own = await Compiler.create(
        resolveConfig({ root, schema: 'schema.graphql', backend: 'typescript', keys: { Bot: null } }),
      );
      try {
        expect(own.keyFragmentsOf('Actor')).toEqual([{ on: 'Node', keys: ['id'], types: ['Organization', 'User'] }]);
        expect(own.keyFieldsOf('Bot')).toEqual([]);
      } finally {
        own.close();
      }
    },
    COLD_START,
  );

  it('startQuery(object) of a type without a key is TACTIQL1348', () => {
    const result = compiler.transform(join(root, 'src', 'BotCard.tsx'))!;
    expect(result.diagnostics.map((diagnostic) => `${diagnostic.code} ${diagnostic.message}`)).toEqual([
      'TACTIQL1348 startQuery(bot) reads Bot again by its key, and the config says Bot has none (keys: { Bot: null }), so nothing says which ' +
        'Bot to ask for. Read what BotCard shows from "bot" itself: it comes with the query of the component that renders BotCard, in the same request.',
    ]);
  });

  it(
    'a type it names, with key fields or null, is no longer noted',
    async () => {
      const withGraphcache = await Compiler.create(
        resolveConfig({
          root,
          schema: 'schema.graphql',
          backend: 'typescript',
          graphcache: true,
          keys: { ...keys, Mannequin: null },
        }),
      );
      try {
        expect(withGraphcache.keylessNote(withGraphcache.check().operations)).toContain('Team has no key');
        expect(withGraphcache.keylessNote(withGraphcache.check().operations)).not.toContain('Mannequin');
      } finally {
        withGraphcache.close();
      }
    },
    COLD_START,
  );

  it('gives Graphcache the same keys', async () => {
    const graphcache = await graphcacheOf({ root, schema: 'schema.graphql', graphcache: true, keys });
    expect(Object.keys(graphcache.keys).sort()).toEqual(['Bot', 'Mannequin', 'Organization', 'Repository', 'Team']);
    expect(graphcache.keys.Bot!({ __typename: 'Bot', id: 'b1' })).toBeNull();
    expect(graphcache.keys.Organization!({ __typename: 'Organization', id: 'o1', login: 'urql-graphql' })).toBe(
      'urql-graphql',
    );
    expect(
      graphcache.keys.Repository!({ __typename: 'Repository', id: 'r1', nameWithOwner: 'urql-graphql/urql' }),
    ).toBe('urql-graphql/urql');
  });

  it('with keyFields: false, keys only the types it names', async () => {
    const graphcache = await graphcacheOf({
      root,
      schema: 'schema.graphql',
      graphcache: true,
      keyFields: false,
      keys: { Repository: ['nameWithOwner'] },
    });
    expect(Object.keys(graphcache.keys)).toEqual(['Repository']);
  });
});

describe("the config's keys must fit the schema", () => {
  const root = project();
  const problem = (keys: Record<string, string[] | null>) => {
    try {
      generatedFiles(resolveConfig({ root, schema: 'schema.graphql', keys }), SchemaModel.fromSDL(ACTOR_SDL));
      return undefined;
    } catch (error) {
      return (error as Error).message;
    }
  };

  it('names object types, and scalar fields of them without arguments', () => {
    expect(problem({ Repository: ['owner', 'name'] })).toBe(
      "tactiql: the config's keys do not fit the schema. keys: { Repository: [...] }: Repository.owner is Actor!, an object; a key field holds a " +
        'value (a scalar or an enum) of Repository itself.',
    );
    expect(problem({ Actor: ['login'] })).toBe(
      "tactiql: the config's keys do not fit the schema. keys: { Actor: ... }: Actor is not an object type; keys are an object type's. Name each " +
        'type it can be (Bot, Mannequin, Organization, ...).',
    );
    // A type name a type's name starts with (or the other way round), case aside: that type named.
    expect(problem({ Repo: null })).toBe(
      'tactiql: the config\'s keys do not fit the schema. keys: { Repo: ... }: there is no type Repo in the schema (the nearest is "Repository").',
    );
    expect(problem({ Widget: null })).toBe(
      "tactiql: the config's keys do not fit the schema. keys: { Widget: ... }: there is no type Widget in the schema.",
    );
    expect(problem({ Repository: ['issue'] })).toContain('Repository.issue takes arguments; a key field takes none.');
    expect(problem({ Team: ['handle'] })).toContain('Team has no field "handle".');
    // A name a letter or two off a field without arguments: that field named.
    expect(problem({ Team: ['slgu'] })).toContain('Team has no field "slgu" (the nearest is "slug").');
    expect(problem({ Team: ['slug'], Mannequin: null })).toBeUndefined();
  });

  it("names the nearest type and the nearest Query field that returns the type in the config's refetch", () => {
    const model = SchemaModel.fromSDL(ACTOR_SDL);
    expect(refetchProblem(model, 'repository', 'repository')).toBe(
      'there is no type repository in the schema (the nearest is "Repository").',
    );
    expect(refetchProblem(model, 'Repo', 'repository')).toBe(
      'there is no type Repo in the schema (the nearest is "Repository").',
    );
    expect(refetchProblem(model, 'Repository', 'repositry')).toBe(
      'Query has no field "repositry" (the nearest is "repository").',
    );
    // Only a field that returns one Repository is near: node returns a Node, which a Repository is.
    expect(refetchProblem(model, 'Repository', 'nod')).toBe('Query has no field "nod" (the nearest is "node").');
    expect(refetchProblem(model, 'Team', 'repositry')).toBe('Query has no field "repositry".');
  });

  it('each a list of field names, or null', () => {
    expect(() => resolveConfig({ root, schema: 'schema.graphql', keys: { Team: [] } })).toThrow(
      'tactiql: "keys" gives Team []. Give a type its key fields, keys: { Team: [\'id\'] }, or null when it has none: keys: { Team: null }.',
    );
    expect(() => resolveConfig({ root, schema: 'schema.graphql', keys: ['Team'] as never })).toThrow(
      'tactiql: "keys" is ["Team"].',
    );
  });
});
