/**
 * What a save compiles again in a build session: the modules whose output was made from the text of the edited file, and
 * those that searched the project for something the file names now (`Compiler.outputReads`). Every module whose types can
 * come from the file was compiled before, which in an app whose modules import one another is most of a page.
 *
 * Each case edits the body of a file, which leaves what it declares as it was, and holds what the session hands out to
 * what a new one compiles; the cases of a first use are files no search had found, which nothing but the name tells of.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { BuildSession, generatedFiles, resolveConfig, type BackendName } from '../src/index.ts';
import { runtimeStub } from './projectRuntime.ts';

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const SCHEMA = `type Query { todo(id: ID!): Todo  me: User }
type Todo { id: ID! text: String! note: String done: Boolean! author: User! }
type User { id: ID! name: String! email: String }
`;

/** Every module imports `shared.ts`, as an app's modules import its helpers. */
const MODULES: Readonly<Record<string, string>> = {
  'shared.ts': `import { page } from './page';
export function trim(text: string): string { return text.trim(); }
export function open(): number { return page; }
`,
  'page.ts': `import { open } from './shared';
export const page: number = 1;
export function again(): number { return open(); }
`,
  // Data other modules read through a call, under four names.
  'todoData.ts': `import { startQuery } from './graphql';
import { trim } from './shared';
export function useTodo() { trim(''); return startQuery().todo({ id: '1' }); }
`,
  'ownData.ts': `import { startQuery } from './graphql';
import { trim } from './shared';
export default function useMe() { trim(''); return startQuery().me; }
`,
  'barrel.ts': `export { useTodo as useRenamed } from './todoData';
export { default as useProfile } from './ownData';
export * as own from './ownData';
`,
  'unnamed.ts': `import { startQuery } from './graphql';
export default function () { return startQuery().todo({ id: '4' }); }
`,
  // Data handed to what each caller passes.
  'rows.ts': `import { startQuery, type Todo } from './graphql';
export function each(run: (todo: Todo) => string) { const todo = startQuery().todo({ id: '2' }); return todo ? run(todo) : ''; }
export { each as every };
`,
  'Text.ts': `import { each } from './rows';
import { trim } from './shared';
export function Text(): string { return each((todo) => trim(todo.text)); }
`,
  // Imports what it may use, and uses none of it yet. (No module is called what it exports: a search by name would find the
  // path here, and with it this file.)
  'Late.ts': `import { startQuery } from './graphql';
import * as hooks from './todoData';
import * as profile from './ownData';
import * as all from './barrel';
import * as runs from './rows';
void [startQuery, hooks, profile, all, runs];
export function Late(): string { return ''; }
`,
  // Imports the barrel alone: `ownData.ts` is searched for by its importers too, and this is none.
  'Later.ts': `import * as all from './barrel';
void all;
export function Later(): string { return ''; }
`,
};

interface Opened {
  readonly root: string;
  readonly file: (name: string) => string;
  readonly session: BuildSession;
  /** The modules compiled since it was last asked. */
  readonly compiled: () => string[];
}

async function open(backend: BackendName, from?: string): Promise<Opened> {
  const root = from ?? realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-saved-')));
  const file = (name: string) => join(root, 'src', name);
  if (!from) {
    roots.push(root);
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'schema.graphql'), SCHEMA);
    copyFileSync(join(import.meta.dirname, 'fixtures/app/tsconfig.json'), join(root, 'tsconfig.json'));
    copyFileSync(runtimeStub, file('runtime.d.ts'));
    for (const [name, code] of Object.entries(MODULES)) writeFileSync(file(name), code);
    for (const { path, code } of generatedFiles(resolveConfig({ root, schema: 'schema.graphql' })))
      writeFileSync(path, code);
  }
  const session = new BuildSession({ config: { schema: 'schema.graphql', backend }, snapshot: false });
  await session.start(root, { serve: true, production: false });
  let seen: string[] = [];
  const compiler = session.compiler!;
  const transform = compiler.transform.bind(compiler);
  compiler.transform = (id, ...rest) => {
    seen.push(id.slice(root.length + '/src/'.length));
    return transform(id, ...rest);
  };
  const compiled = () => {
    const out = seen.sort();
    seen = [];
    return out;
  };
  return { root, file, session, compiled };
}

/** What each module is served as. */
function serve({ session, file }: Opened, names: readonly string[], into = new Map<string, string>()) {
  for (const name of names) {
    const result = session.transform(file(name), readFileSync(file(name), 'utf8'));
    into.set(name, JSON.stringify([result?.code, result?.diagnostics]));
  }
  return into;
}

/** `Late.ts` or `Later.ts` with something to return. */
const late = (body: string, name = 'Late.ts') => MODULES[name]!.replace("return ''", `return ${body}`);

describe.each<BackendName>(['typescript', 'tsrs'])('a save in a session on %s', (backend) => {
  it(
    'compiles only the modules made from the edited text, not each one its types reach',
    async () => {
      const opened = await open(backend);
      try {
        serve(opened, Object.keys(MODULES));
        opened.compiled();
        // (Every module imports `shared.ts`, which imports it.)
        const page = MODULES['page.ts']!.replace('return open()', 'const now = open(); return now');
        writeFileSync(opened.file('page.ts'), page);
        expect(opened.session.changed([{ file: opened.file('page.ts'), event: 'update' }])).toEqual([]);
        expect(opened.compiled()).toEqual(['shared.ts']);
        // What it declares: every module its types can reach is asked, as before.
        writeFileSync(opened.file('page.ts'), page.replace('page: number', 'page: 1'));
        opened.session.changed([{ file: opened.file('page.ts'), event: 'update' }]);
        expect(opened.compiled()).toContain('todoData.ts');
      } finally {
        opened.session.close();
      }
    },
    compileLimit(3),
  );

  it(
    'compiles the module whose text a file starts to name, however it names it',
    async () => {
      const opened = await open(backend);
      const { session, file } = opened;
      try {
        const names = Object.keys(MODULES);
        const served = serve(opened, names);
        const cases: readonly (readonly [how: string, code: string, reached: string, name?: string])[] = [
          ['a namespace', late(`hooks.useTodo()?.note ?? ''`), 'todoData.ts'],
          ['the name of a re-export', late(`all.useRenamed()?.author.name ?? ''`), 'todoData.ts'],
          ['the default of a namespace', late(`profile.default()?.email ?? ''`), 'ownData.ts'],
          ['the name a default is exported under', late(`all.useProfile()?.name ?? ''`), 'ownData.ts'],
          [
            'the default of a namespace in another',
            late(`all.own.default()?.email ?? ''`, 'Later.ts'),
            'ownData.ts',
            'Later.ts',
          ],
          ['an import that was not there', `import it from './unnamed';\n${late(`it()?.note ?? ''`)}`, 'unnamed.ts'],
          ['a callback', late(`runs.each((todo) => todo.note ?? '')`), 'rows.ts'],
          ['a callback, by another name', late(`runs.every((todo) => todo.author.name)`), 'rows.ts'],
        ];
        for (const [how, code, reached, name = 'Late.ts'] of cases) {
          for (const text of [code, MODULES[name]!]) {
            writeFileSync(file(name), text);
            const sent = session
              .changed([{ file: file(name), event: 'update' }])
              .map((id) => id.slice(opened.root.length + '/src/'.length));
            if (text === code) expect(sent, how).toContain(reached);
            serve(opened, [name, ...sent], served);
            const cold = await open(backend, opened.root);
            try {
              expect(served, `${how}, ${text === code ? 'written' : 'gone'}`).toEqual(serve(cold, names));
            } finally {
              cold.session.close();
            }
          }
        }
      } finally {
        session.close();
      }
    },
    compileLimit(12),
  );

  it(
    'counts a change of declarations the checker had from a transform before word of it came',
    async () => {
      const opened = await open(backend);
      const { session, file } = opened;
      try {
        serve(opened, Object.keys(MODULES));
        // The tool compiles the new text first (a page loaded between the save and its event), then a save that changes a body.
        const declares = MODULES['page.ts']!.replace('page: number', 'page: 1');
        writeFileSync(file('page.ts'), declares);
        session.transform(file('page.ts'), declares);
        opened.compiled();
        writeFileSync(file('page.ts'), `${declares}void 0;\n`);
        session.changed([{ file: file('page.ts'), event: 'update' }]);
        expect(opened.compiled()).toContain('todoData.ts');
      } finally {
        session.close();
      }
    },
    compileLimit(2),
  );
});
