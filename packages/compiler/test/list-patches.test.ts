/**
 * An optimistic patch of a list field of one object (NOGQL1074 otherwise): written from
 * the list itself, removing some of its objects or putting them in another order, it is a
 * list of references to objects already on screen, which each query shows from its own
 * items; a list with an object that is not in it is an insert, and the help writes it out.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BackendName } from '../src/backend.ts';
import { Compiler, resolveConfig, type Diagnostic } from '../src/index.ts';

const runtime = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'runtime', 'src');



const SDL = `
type Query { todos: [Todo!]! }
type Todo { id: ID! text: String! labels: [Label!]! }
type Label { id: ID! name: String! }
type Mutation { removeLabel(todoId: ID!, labelId: ID!): Todo! sortLabels(todoId: ID!): Todo! addLabel(todoId: ID!, name: String!): Label! }
`;

const FILES: Record<string, string> = {
  'react.d.ts': `declare namespace JSX {
  interface IntrinsicElements { [name: string]: any }
  interface Element {}
  interface ElementChildrenAttribute { children: {} }
}
`,
  'Labels.tsx': `import { startMutation, startQuery, temporaryId, type Todo } from './graphql';

function Row({ todo, id, name }: { todo: Todo; id: string; name: string }) {
  const mutation = startMutation();
  const edit = () => {
    // From the list itself: some of its objects, or all of them in another order.
    mutation.removeLabel({ todoId: todo.id, labelId: id }, { optimistic: { id: todo.id, labels: todo.labels.filter((label) => label.id !== id) } });
    mutation.sortLabels({ todoId: todo.id }, { optimistic: { id: todo.id, labels: [...todo.labels].sort((a, b) => a.name.localeCompare(b.name)) } });
    mutation.sortLabels({ todoId: todo.id }, { optimistic: { id: todo.id, labels: todo.labels.toReversed() } });
    mutation.removeLabel({ todoId: todo.id, labelId: id }, { optimistic: { id: todo.id, labels: todo.labels.slice(1) } });
    // Not from the list: a new object, objects made anew, none.
    mutation.sortLabels({ todoId: todo.id }, { optimistic: { id: todo.id, labels: [...todo.labels, { id: temporaryId(), name }] } });
    mutation.sortLabels({ todoId: todo.id }, { optimistic: { id: todo.id, labels: todo.labels.map((label) => ({ id: label.id, name: label.name })) } });
    mutation.sortLabels({ todoId: todo.id }, { optimistic: { id: todo.id, labels: [] } });
  };
  return <li onClick={edit}>{todo.text} {todo.labels.map((label) => label.name).join(', ')}</li>;
}

export function Labels({ id, name }: { id: string; name: string }) {
  const query = startQuery();
  return <ul>{query.todos.map((todo) => <Row key={todo.id} todo={todo} id={id} name={name} />)}</ul>;
}
`,
};

describe.each<BackendName>(['typescript', 'tsrs'])('a patch that writes a list of objects, on %s', (backend) => {
  let compiler: Compiler;
  let root: string;
  let diagnostics: Diagnostic[];
  beforeAll(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'nogql-list-patches-')));
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'schema.graphql'), SDL);
    writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({
      compilerOptions: {
        target: 'es2023', module: 'esnext', jsx: 'preserve', moduleResolution: 'bundler', strict: true, noEmit: true, skipLibCheck: true, types: [],
        paths: { '@nogql/runtime': [join(runtime, 'index.ts')], '@nogql/runtime/*': [join(runtime, '*.ts')] },
      },
      include: ['src'],
    }));
    for (const [name, text] of Object.entries(FILES)) writeFileSync(join(root, 'src', name), text);
    const config = resolveConfig({ root, schema: 'schema.graphql', backend });
    compiler = await Compiler.create(config);
    compiler.writeSchemaModule();
    compiler.update({ created: [config.output] });
    diagnostics = compiler.check().diagnostics;
  }, 240_000);
  afterAll(() => {
    compiler?.close();
    rmSync(root, { recursive: true, force: true });
  });

  const of = (file: string) => diagnostics.filter((diagnostic) => diagnostic.file.endsWith(`/${file}`))
    .map((diagnostic) => `${diagnostic.line} ${diagnostic.severity} ${diagnostic.code}: ${diagnostic.message}`);


  const lines = () => diagnostics.map((diagnostic) => `${diagnostic.line} ${diagnostic.code}`);

  it('takes a list written from the list itself, some of its objects or all in another order', () => {
    expect(lines().filter((line) => Number(line.split(' ')[0]) < 12)).toEqual([]);
  });

  it('reports any other list of objects, with help naming references and inserts', () => {
    expect(lines()).toEqual(['12 NOGQL1074', '13 NOGQL1074', '14 NOGQL1074']);
    const [added] = diagnostics;
    expect(added!.message).toContain('insert: { into: todo.labels, value: { id: temporaryId(), ... } }');
    expect(added!.message).toContain('todo.labels.filter((label) => ...)');
    // The help is the recipe for this cause (an object added); the message names the other (remove or reorder).
    expect(added!.recipe).toBe('insert');
    expect(added!.help).toContain('Add an object: insert it into the list');
  });
});
