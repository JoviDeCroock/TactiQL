/**
 * The snapshot a dev server keeps writes where each field is read, also in the modules an operation hands its data to
 * (`Compiler.handedBy`). After an edit it looks for those reads by the members the data was handed to, so the file must
 * stay what a check of the whole project writes, and a module that reads none of them must not be analysed for it.
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { type BackendName, BuildSession, renderSnapshot, snapshotOf } from '../src/index.ts';
import { linkRuntime, runtimeStub } from './projectRuntime.ts';

const SCHEMA =
  'type Query { todos: [Todo!]! viewer: User }\ntype Todo { id: ID! text: String! done: Boolean! }\ntype User { id: ID! name: String! }\n';

const LABEL = `export interface Labelled {
  text: string;
  done: boolean;
}

export function label(item: Labelled) {
  return item.text.trim();
}
`;
const CUT = `
function cut(item: Labelled) {
  return item.text.slice(0, 9);
}
`;
/** A list that hands each todo to a function of another module, and modules around it that only its output depends on. */
const APP: Record<string, string> = {
  'List.tsx': `import { startQuery } from './graphql';
import { label } from './label';

export function List({ title }: { title: string }) {
  const todos = startQuery().todos;
  return <ul title={title}>{todos.map((todo) => <li key={todo.id}>{label(todo)}</li>)}</ul>;
}
`,
  'label.ts': LABEL,
  'shout.ts': `import type { Labelled } from './label';

export function shout(item: Labelled) {
  return item ? '!' : '';
}
`,
  // Renders the list, so what the list is given comes from here; reads a \`text\` that is no todo's.
  'Page.tsx': `import { List } from './List';

const heading = { text: 'Todos' };

export function Page() {
  return <List title={heading.text} />;
}
`,
  // Has a query of its own, and renders the list.
  'Home.tsx': `import { startQuery } from './graphql';
import { List } from './List';

export function Home() {
  return <List title={startQuery().viewer?.name ?? ''} />;
}
`,
};

const replaced = (file: string, from: string, to: string) => {
  if (!APP[file]!.includes(from)) throw new Error(`${file} has no ${from}`);
  return { [file]: APP[file]!.replace(from, to) };
};

it.each<BackendName>(['typescript', 'tsrs'])(
  'the snapshot written after an edit: a check of the whole project’s, from the modules the data was handed to alone (%s)',
  async (backend) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-readers-')));
    const src = (name: string) => join(root, 'src', name);
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'schema.graphql'), SCHEMA);
    writeFileSync(
      join(root, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          target: 'es2022',
          module: 'esnext',
          moduleResolution: 'bundler',
          jsx: 'preserve',
          skipLibCheck: true,
          types: [],
        },
        include: ['src'],
      }),
    );
    writeFileSync(src('runtime.d.ts'), readFileSync(runtimeStub));
    linkRuntime(root);
    for (const [name, text] of Object.entries(APP)) writeFileSync(src(name), text);
    const session = new BuildSession({ config: { root, schema: 'schema.graphql', backend, snapshot: true } });
    try {
      await session.start(root, { serve: true, production: false });
      const compiler = session.compiler!;
      const handOut = (files: readonly string[]) =>
        files.forEach((file) => session.transform(file, readFileSync(file, 'utf8')));
      const written = () => readFileSync(join(root, 'tactiql.operations.graphql'), 'utf8');
      const whole = () => renderSnapshot(snapshotOf(compiler, compiler.check().operations));
      /** Saves these files, compiles what the session says, and writes the snapshot: the modules analysed for the write. */
      const save = (files: Record<string, string>) => {
        for (const [name, text] of Object.entries(files)) writeFileSync(src(name), text);
        const edited = Object.keys(files).map(src);
        handOut([...edited, ...session.changed(edited.map((file) => ({ file, event: 'update' as const })))]);
        const asked = new Set<string>();
        const { analyze } = compiler;
        compiler.analyze = (file) => (asked.add(basename(file)), analyze.call(compiler, file));
        try {
          session.writeSnapshot();
        } finally {
          compiler.analyze = analyze;
        }
        return [...asked].sort();
      };
      handOut(compiler.sourceFiles());
      session.writeSnapshot();
      expect(written()).toBe(whole());
      expect(written()).toContain('src/label.ts › label\n    text');

      // One after another. What each write must say besides, and never that `Page` was asked, whose `text` is no todo's.
      const steps: readonly (readonly [files: Record<string, string>, says: string])[] = [
        [
          replaced('List.tsx', '<ul title={title}>', '<ul title={title} id={todos[0]?.id}>'),
          'src/label.ts › label\n    text',
        ],
        // The reader changes, not the module with the query: another member, then another function.
        [replaced('label.ts', 'item.text.trim()', "item.done ? '' : item.text"), 'src/label.ts › label\n    done'],
        [{ 'label.ts': LABEL.replace('item.text.trim()', 'cut(item)') + CUT }, 'src/label.ts › cut\n    text'],
        // Another module reads it, saved alone.
        [
          replaced('shout.ts', "item ? '!' : ''", 'item.text.toUpperCase()'),
          'src/label.ts › cut, src/shout.ts › shout\n    text',
        ],
        [replaced('shout.ts', 'item', 'todo'), 'src/label.ts › cut\n    text'],
        // By its name in a pattern.
        [
          { 'label.ts': LABEL.replace('item: Labelled', '{ text }: Labelled').replace('item.text', 'text') },
          'src/label.ts › label\n    text',
        ],
        [APP, 'src/label.ts › label\n    text'],
      ];
      for (const [files, says] of steps) {
        expect(save(files)).not.toContain('Page.tsx');
        expect(written()).toBe(whole());
        expect(written()).toContain(says);
      }
    } finally {
      session.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
  compileLimit(5),
);
