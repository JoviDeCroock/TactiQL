/**
 * What a build session compares to tell a build tool which modules changed: everything the
 * tool shows of a module, not only its code. A diagnostic's related location names a line of
 * another file, so an edit there that moves the line changes what the tool shows, while the
 * module's code and its own diagnostics' spans stay the same.
 */
import { cpSync, mkdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { BuildSession, type BackendName } from '../src/index.ts';
import { compileLimit } from '../../../vitest.shared.ts';

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, 'fixtures', 'app');
/** Inside the package, so the copies resolve what the fixture resolves. */
const scratch = join(here, '.scratch', `handed-${process.pid}`);

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The fixture app's modules this test needs, with the schema module and declarations they compile with. */
const FILES = [
  'graphql.ts',
  'graphql.testing.ts',
  'jsx.d.ts',
  'modules.d.ts',
  'react.d.ts',
  'runtime.d.ts',
  'signals.d.ts',
  'argErrors.tsx',
  'ArgItem.tsx',
  'ArgProps.tsx',
];

describe.each<BackendName>(['typescript', 'tsrs'])('a session on %s', (backend) => {
  it(
    'keeps rejecting a broken or missing schema until it can load the entire edit',
    async () => {
      const root = join(scratch, `${backend}-reload`);
      mkdirSync(join(root, 'src'), { recursive: true });
      for (const name of ['schema.graphql', 'tsconfig.json']) cpSync(join(app, name), join(root, name));
      for (const name of FILES.slice(0, 7)) cpSync(join(app, 'src', name), join(root, 'src', name));
      const schema = join(root, 'schema.graphql');
      const original = readFileSync(schema);
      const child = join(root, 'src', 'label.ts');
      const parent = join(root, 'src', 'Page.ts');
      const code =
        "import { startQuery } from './graphql';\nimport { label } from './label';\nexport function Page() { return label(startQuery().todos({ limit: 1 })[0]!); }\n";
      const label = (field: string) =>
        `import type { Todo } from './graphql';\nexport function label(todo: Todo) { return todo.${field}; }\n`;
      writeFileSync(parent, code);
      writeFileSync(child, label('text'));
      const session = new BuildSession({ config: { schema: 'schema.graphql', backend, persisted: true } });
      await session.start(root, { serve: false, production: true });
      try {
        const read = () => session.transform(parent, code)!.operations[0]!.document;
        expect(read()).toMatch(/\btext\b/);
        writeFileSync(schema, 'type Query {');
        const saved = new Date('2024-01-02T03:04:05Z');
        writeFileSync(child, label('done'));
        utimesSync(child, saved, saved);
        expect(() =>
          session.changed([
            { file: child, event: 'update' },
            { file: schema, event: 'update' },
          ]),
        ).toThrow('Syntax Error');
        expect(session.failed).toBe(true);
        expect(read).toThrow('Syntax Error');
        expect(() => session.manifest()).toThrow('Syntax Error');
        expect(() => session.rebuild()).toThrow('Syntax Error');

        // The watcher reports only the fix. The reader changed in the failed batch.
        writeFileSync(schema, original);
        expect(session.changed([{ file: schema, event: 'update' }])).toContain(parent);
        expect(read()).toMatch(/\bdone\b/);
        rmSync(schema);
        expect(() => session.rebuild()).toThrow('cannot read the schema file');
        expect(() => session.rebuild()).toThrow('cannot read the schema file');
        writeFileSync(schema, original);
        session.rebuild();
        expect(session.failed).toBe(false);
        expect(read()).toMatch(/\bdone\b/);

        // A copy tool can keep the old size and modification time. The
        // bundler has no event to pass on for the imported reader.
        writeFileSync(child + '.new', label('text'));
        utimesSync(child + '.new', saved, saved);
        renameSync(child + '.new', child);
        expect(session.rebuild()).toContain(parent);
        expect(read()).toMatch(/\btext\b/);
        expect(read()).not.toMatch(/\bdone\b/);
      } finally {
        session.close();
      }
    },
    compileLimit(2),
  );

  it(
    'reports a module whose related location moves with an edit of another file',
    async () => {
      const root = join(scratch, backend);
      rmSync(root, { recursive: true, force: true });
      mkdirSync(join(root, 'src'), { recursive: true });
      for (const name of ['schema.graphql', 'tsconfig.json']) cpSync(join(app, name), join(root, name));
      for (const name of FILES) cpSync(join(app, 'src', name), join(root, 'src', name));
      const errors = join(root, 'src', 'argErrors.tsx');
      const props = join(root, 'src', 'ArgProps.tsx');
      const session = new BuildSession({ config: { schema: 'schema.graphql', backend } });
      await session.start(root, { serve: true, production: false });
      try {
        const related = () =>
          session
            .transform(errors, readFileSync(errors, 'utf8'))!
            .diagnostics.flatMap((diagnostic) =>
              (diagnostic.related ?? [])
                .filter((at) => at.file === props)
                .map((at) => `${diagnostic.code} ${at.line}:${at.column}`),
            );
        for (const file of session.compiler!.sourceFiles()) session.transform(file, readFileSync(file, 'utf8'));
        // TACTIQL1011: the prop that `ArgProps` declares, where it declares it.
        const before = related();
        expect(before).toHaveLength(1);
        const [code, line] = before[0]!.split(/[ :]/);

        writeFileSync(props, `// A line above everything.\n${readFileSync(props, 'utf8')}`);
        expect(session.changed([{ file: props, event: 'update' }])).toContain(errors);
        expect(related()).toEqual([`${code} ${Number(line) + 1}:1`]);
      } finally {
        session.close();
      }
    },
    compileLimit(2),
  );

  it(
    "compiles again the parent whose document spreads a module's fragment when a module of that module's file name comes",
    async () => {
      const root = join(scratch, `${backend}-names`);
      rmSync(root, { recursive: true, force: true });
      mkdirSync(join(root, 'src', 'users'), { recursive: true });
      mkdirSync(join(root, 'src', 'orders'), { recursive: true });
      for (const name of ['schema.graphql', 'tsconfig.json']) cpSync(join(app, name), join(root, name));
      for (const name of FILES.slice(0, 7)) cpSync(join(app, 'src', name), join(root, 'src', name));
      const list = (field: string) =>
        `import type { Todo } from '../graphql';\n\nexport function List({ todo }: { todo: Todo }) {\n  return <li>{todo.${field}}</li>;\n}\n`;
      const child = join(root, 'src', 'users', 'List.tsx');
      const parent = join(root, 'src', 'Page.tsx');
      writeFileSync(child, list('text'));
      writeFileSync(
        parent,
        `import { startQuery } from './graphql';\nimport { List } from './users/List';\n\nexport function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo ? <List todo={todo} /> : null;\n}\n`,
      );
      const session = new BuildSession({ config: { schema: 'schema.graphql', backend } });
      await session.start(root, { serve: true, production: false });
      try {
        const fragments = () => session.transform(parent, readFileSync(parent, 'utf8'))!.code!.match(/fragment \w+/g);
        for (const file of session.compiler!.sourceFiles()) session.transform(file, readFileSync(file, 'utf8'));
        expect(fragments()).toEqual(['fragment List_todo']);

        // orders/List.tsx comes, as deep: users/List.tsx is users_List now, and the parent's document says so.
        const other = join(root, 'src', 'orders', 'List.tsx');
        writeFileSync(other, list('done'));
        // The parent's document names the fragment; the child's own code does not, and is the same.
        expect(session.changed([{ file: other, event: 'create' }])).toContain(parent);
        expect(fragments()).toEqual(['fragment users_List_todo']);
      } finally {
        session.close();
      }
    },
    compileLimit(2),
  );
});
