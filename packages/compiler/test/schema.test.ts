/**
 * The server's schema, taken as it is: a schema graphql-js calls invalid for a rule that does not
 * concern the documents (GitHub's has an implementation's `id` deprecated where `Node.id` is not)
 * compiles, and what graphql-js says of it is the schema's `problems`, for the note of
 * `tactiql check`. A schema codegen cannot type (a field of a type it does not define, a field
 * returning a union of nothing) is TACTIQL2006 when the compiler starts, at the type and field in
 * the schema file. A read that does reach what is wrong (an interface's field that a type claiming the interface
 * lacks) is TACTIQL2007 at the read.
 */
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Compiler, resolveConfig, SchemaModel } from '../src/index.ts';
import { compileLimit } from '../../../vitest.shared.ts';
import { runtimeStub } from './projectRuntime.ts';

// GitHub's shape (Shopify's Storefront API has it too): Project implements Node and deprecates its id. And a
// type that claims an interface and leaves out one of its fields (Project implements Named, with no name).
const AS_IS = `interface Node {
  id: ID!
}

interface Named {
  name: String!
}

type Project implements Node & Named {
  id: ID! @deprecated(reason: "Use number")
  number: Int!
}

type Team implements Named {
  name: String!
}

type Query {
  project(number: Int!): Project
  owner: Named
}
`;

const PROBLEMS = [
  'Interface field Node.id is not deprecated, so implementation field Project.id must not be deprecated.',
  'Interface field Named.name expected but Project does not provide it.',
];

const worlds: string[] = [];
afterAll(() => {
  for (const world of worlds) rmSync(world, { recursive: true, force: true });
});

function world(sdl: string, module: string): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-schema-')));
  worlds.push(root);
  mkdirSync(join(root, 'src'));
  copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
  writeFileSync(join(root, 'schema.graphql'), sdl);
  writeFileSync(
    join(root, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        target: 'es2023',
        module: 'esnext',
        moduleResolution: 'bundler',
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        types: [],
      },
      include: ['src'],
    }),
  );
  writeFileSync(join(root, 'src', 'project.ts'), module);
  return root;
}

async function checked(module: string) {
  const root = world(AS_IS, module);
  const config = resolveConfig({ root, schema: 'schema.graphql', backend: 'typescript' });
  const compiler = await Compiler.create(config);
  try {
    return { ...compiler.check(), problems: compiler.schema.problems };
  } finally {
    compiler.close();
  }
}

describe('a schema graphql-js calls invalid', () => {
  it(
    'compiles against it as it is, and lists what graphql-js says once, as its problems',
    async () => {
      const { diagnostics, operations, problems } = await checked(
        "import { startQuery } from './graphql';\n\nexport function projectNumber() {\n  return startQuery().project({ number: 1 })?.number;\n}\n",
      );
      expect(diagnostics.map((diagnostic) => `${diagnostic.code}: ${diagnostic.message}`)).toEqual([]);
      expect(operations.map((operation) => operation.document)).toEqual([expect.stringContaining('number')]);
      expect(problems).toEqual(PROBLEMS);
    },
    compileLimit(3),
  );

  it(
    "a read of an interface's field that a type implementing it lacks is TACTIQL2007 at the read; narrowed, it compiles",
    async () => {
      const read = await checked(
        "import { startQuery } from './graphql';\n\nexport function ownerName() {\n  return startQuery().owner?.name;\n}\n",
      );
      expect(
        read.diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.line, diagnostic.recipe, diagnostic.message]),
      ).toEqual([
        [
          'TACTIQL2007',
          4,
          'narrow-to-types',
          '"startQuery().owner?.name" reads Named.name, which Project does not have, though the schema says it implements Named: the server\'s ' +
            "answer for a Project has no name. Read it where the value is narrowed to a type that has the field (by __typename), or have the server's schema fixed.",
        ],
      ]);
      const narrowed = await checked(
        "import { startQuery } from './graphql';\n\nexport function ownerName() {\n  const owner = startQuery().owner;\n  return owner?.__typename === 'Team' ? owner.name : null;\n}\n",
      );
      expect(narrowed.diagnostics.map((diagnostic) => `${diagnostic.code}: ${diagnostic.message}`)).toEqual([]);
      expect(narrowed.operations[0]!.document).toMatch(/\.\.\. on Team \{\n\s+__typename\n\s+name\n/);
    },
    compileLimit(3),
  );

  it('lists the rules of SDL among the problems: a directive nobody declared', () => {
    const model = SchemaModel.fromSDL('type Query {\n  name: String @cost(weight: 2)\n}\n');
    expect(model.problems).toEqual(['Unknown directive "@cost".']);
    expect(SchemaModel.fromSDL('type Query {\n  name: String\n}\n').problems).toEqual([]);
  });
});

describe('a schema codegen cannot type (TACTIQL2006)', () => {
  it(
    'a field of a type the schema does not define: each, at its place in the schema file',
    async () => {
      const root = world(
        'type Query {\n  project: Project\n}\n\ntype Project {\n  id: ID!\n  owner: Owner\n  files(after: Cursor): [String!]\n}\n',
        'export {};\n',
      );
      // The file as the config names it, from the project's root (this process's working directory is elsewhere).
      await expect(
        Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend: 'typescript' })),
      ).rejects.toThrow(
        'tactiql: TACTIQL2006 the schema refers to 2 types it does not define:\n' +
          '  schema.graphql:7:10 - Project.owner has type Owner, which the schema does not define.\n' +
          '  schema.graphql:8:16 - Project.files(after:) has type Cursor, which the schema does not define.\n',
      );
    },
    compileLimit(1),
  );

  it('a field returning a union with no member types, in the file of several it is in; an unused one is a problem only', () => {
    const files = [
      { file: 'base.graphql', start: 0, text: 'type Query {\n  project: Project\n}\n' },
      {
        file: 'project.graphql',
        start: 'type Query {\n  project: Project\n}\n'.length + 2,
        text: 'union Owner\n\ntype Project {\n  owner: Owner\n}\n',
      },
    ];
    const sdl = files.map((file) => file.text).join('\n\n');
    expect(() => SchemaModel.fromSDL(sdl, files)).toThrow(
      '  project.graphql:4:10 - Project.owner returns the union Owner, which has no member types.',
    );
    const unused = SchemaModel.fromSDL('union Owner\n\ntype Query {\n  name: String\n}\n');
    expect(unused.problems).toEqual(['Union type Owner must define one or more member types.']);
  });
});
