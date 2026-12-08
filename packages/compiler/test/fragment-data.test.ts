/**
 * Query data a component receives (its fragment's data) written into an inserted value
 * (`author: viewer`): it has to have what the list's items read under the field. What the
 * object has at run time is what the query that renders the component selects of it, which
 * the component's own reads are only part of (other readers of the same object add theirs),
 * and a read under a condition is selected only when the condition holds.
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
type Query { todos(limit: Int): [Todo!]! viewer: User! }
type Todo { id: ID! text: String! author: User! }
type User { id: ID! name: String! }
type Mutation { addTodo(text: String!): Todo! }
`;

const FILES: Record<string, string> = {
  'react.d.ts': `declare namespace JSX {
  interface IntrinsicElements { [name: string]: any }
  interface Element {}
  interface ElementChildrenAttribute { children: {} }
}
`,
  // The list's items read their author's name; the viewer's name is read here too.
  'List.tsx': `import { startQuery, type Todo } from './graphql';
import { Copy } from './Copy';
import { Guarded } from './Guarded';

function Line({ todo }: { todo: Todo }) {
  return <li>{todo.text} by {todo.author.name}</li>;
}

export function List({ show }: { show: boolean }) {
  const query = startQuery();
  const viewer = query.viewer;
  return (
    <ul>
      {query.todos({ limit: 10 }).map((todo) => <Line key={todo.id} todo={todo} />)}
      <p>{viewer.name}</p>
      <Copy viewer={viewer} />
      <Guarded viewer={query.viewer} show={show} />
    </ul>
  );
}
`,
  // Reads only the viewer's id: the query that renders it selects the name too (List reads it).
  'Copy.tsx': `import { startMutation, startQuery, temporaryId, type User } from './graphql';

export function Copy({ viewer }: { viewer: User }) {
  const query = startQuery();
  const mutation = startMutation();
  const add = () => mutation.addTodo({ text: 'new' }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text: 'new', author: viewer } } });
  return <button id={viewer.id} onClick={add}>add {query.todos({ limit: 10 }).length}</button>;
}
`,
  // Reads the viewer's name only when shown: when it is not, the query does not select it.
  'Guarded.tsx': `import { startMutation, startQuery, temporaryId, type User } from './graphql';

export function Guarded({ viewer, show }: { viewer: User; show: boolean }) {
  const query = startQuery();
  const mutation = startMutation();
  const add = () => mutation.addTodo({ text: 'new' }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text: 'new', author: viewer } } });
  return <button id={viewer.id} onClick={add}>{show ? viewer.name : ''} {query.todos({ limit: 10 }).length}</button>;
}
`,
};

describe.each<BackendName>(['typescript', 'tsrs'])('query data a component receives, inside an inserted value, on %s', (backend) => {
  let compiler: Compiler;
  let root: string;
  let diagnostics: Diagnostic[];
  beforeAll(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'nogql-fragment-data-')));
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


  it('says what a value with data a component receives was checked against, where other readers add what the list needs', () => {
    expect(of('Copy.tsx')).toEqual([
      expect.stringMatching(/^6 error NOGQL1129: author: viewer in the value addTodo\(\) inserts into query\.todos\(\{ limit: 10 \}\) is query data without "name", .*\(Checked against what Copy_viewer \(Copy\.tsx:3\) selects of viewer, the component's own reads: what other components read of the same object, in the queries that render it, is not counted, as it may not be there in each of them\.\)$/),
    ]);
  });

  it('does not count a field the data selects only under a condition', () => {
    expect(of('Guarded.tsx')).toEqual([
      expect.stringMatching(/^6 error NOGQL1129: author: viewer in the value addTodo\(\) inserts into query\.todos\(\{ limit: 10 \}\) is query data that has "name" only when show is true, which List_Line_todo \(List\.tsx:6\) reads on the author of each item of that list.* Read viewer\.name where viewer comes from, where no condition is around the read/),
    ]);
  });

  it('says nothing of the component that only renders', () => {
    expect(of('List.tsx')).toEqual([]);
  });
});
