/**
 * "Go to definition" into the schema (`schemaAt`): from a read in the code or a field's member in the generated module to
 * the field's name in the SDL file that defines it, an `extend type` in its own file included, with its description and
 * deprecation; for a schema read from an introspection result, the file without a range.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSchema, introspectionFromSchema } from 'graphql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, resolveConfig, schemaAt, writeSchemaModule, type BackendName } from '../src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, 'fixtures', 'deprecated');
const scratch = join(here, '.scratch');

const BASE = `type Query {
  todos: [Todo!]!
}

type Todo {
  id: ID!
  "What the todo says."
  text: String!
  title: String! @deprecated(reason: "Use \`text\`.")
}
`;
const EXTRA = `# Fields another team adds.
extend type Todo {
  "Added by an extension."
  label: String!
}
`;
const READS = `import { startQuery, type Todo } from './graphql';

function Row({ todo }: { todo: Todo }) {
  return <li>{todo.text} {todo.title} {todo.label}</li>;
}

export function Page() {
  return <ul>{startQuery().todos.map((todo) => <Row key={todo.id} todo={todo} />)}</ul>;
}
`;

/** A project of the fixture's declarations with these schema files. */
function project(parent: string, schema: Record<string, string>): string {
  const root = realpathSync(mkdtempSync(join(parent, 'schema-at-')));
  copyFileSync(join(fixture, 'tsconfig.json'), join(root, 'tsconfig.json'));
  mkdirSync(join(root, 'src'));
  for (const name of ['jsx.d.ts', 'modules.d.ts', 'react.d.ts', 'runtime.d.ts', 'signals.d.ts'])
    copyFileSync(join(fixture, 'src', name), join(root, 'src', name));
  writeFileSync(join(root, 'src', 'reads.tsx'), READS);
  for (const [name, text] of Object.entries(schema)) writeFileSync(join(root, name), text);
  return root;
}

describe.each<BackendName>(['typescript', 'tsrs'])('the schema definition of a field, on %s', (backend) => {
  let sdl: Compiler;
  let introspected: Compiler;
  let roots: string[] = [];
  beforeAll(async () => {
    mkdirSync(scratch, { recursive: true });
    const sdlRoot = project(scratch, { 'schema.graphql': BASE, 'extra.graphql': EXTRA });
    const jsonRoot = project(scratch, {
      'schema.json': JSON.stringify(introspectionFromSchema(buildSchema(`${BASE}\n${EXTRA}`))),
    });
    roots = [sdlRoot, jsonRoot];
    const sdlConfig = resolveConfig({ root: sdlRoot, schema: ['schema.graphql', 'extra.graphql'], backend });
    const jsonConfig = resolveConfig({ root: jsonRoot, schema: 'schema.json', backend });
    writeSchemaModule(sdlConfig);
    writeSchemaModule(jsonConfig);
    sdl = await Compiler.create(sdlConfig);
    introspected = await Compiler.create(jsonConfig);
  }, compileLimit(2));
  afterAll(() => {
    sdl?.close();
    introspected?.close();
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  const at = (root: string, name: string, needle: string, delta = 0) => {
    const text = readFileSync(join(root, name), 'utf8');
    const index = text.indexOf(needle);
    if (index < 0) throw new Error(`no ${needle} in ${name}`);
    return index + delta;
  };

  it('goes from a read or a generated member to the field in its SDL file, an extension in its own', () => {
    const [root] = roots as [string];
    const reads = join(root, 'src', 'reads.tsx');
    const text = schemaAt(sdl, reads, at(root, 'src/reads.tsx', 'todo.text', 5))!;
    expect(text).toEqual([
      {
        coordinate: 'Todo.text',
        file: join(root, 'schema.graphql'),
        start: BASE.indexOf('text: String'),
        end: BASE.indexOf('text: String') + 4,
        line: 8,
        column: 3,
        description: 'What the todo says.',
      },
    ]);
    expect(schemaAt(sdl, reads, at(root, 'src/reads.tsx', 'todo.title', 5))).toEqual([
      {
        coordinate: 'Todo.title',
        file: join(root, 'schema.graphql'),
        start: BASE.indexOf('title:'),
        end: BASE.indexOf('title:') + 5,
        line: 9,
        column: 3,
        deprecated: 'Use `text`.',
      },
    ]);
    // A field of `extend type Todo`: in extra.graphql, at its line there.
    const label = {
      coordinate: 'Todo.label',
      file: join(root, 'extra.graphql'),
      start: EXTRA.indexOf('label:'),
      end: EXTRA.indexOf('label:') + 5,
      line: 4,
      column: 3,
      description: 'Added by an extension.',
    };
    expect(schemaAt(sdl, reads, at(root, 'src/reads.tsx', 'todo.label', 5))).toEqual([label]);
    // From the generated module's member, the same.
    expect(schemaAt(sdl, join(root, 'src', 'graphql.ts'), at(root, 'src/graphql.ts', '  readonly label', 11))).toEqual([
      label,
    ]);
    // Code that reads nothing.
    expect(schemaAt(sdl, reads, at(root, 'src/reads.tsx', 'function Row'))).toBeUndefined();
    expect([...sdl.textReads().unattributed.keys()]).toEqual([]);
  });

  it('names the introspection result without a range: no line of it is the field', () => {
    const root = roots[1]!;
    expect(schemaAt(introspected, join(root, 'src', 'reads.tsx'), at(root, 'src/reads.tsx', 'todo.label', 5))).toEqual([
      {
        coordinate: 'Todo.label',
        file: join(root, 'schema.json'),
        introspection: true,
        description: 'Added by an extension.',
      },
    ]);
  });
});
