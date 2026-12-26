/**
 * `api.accept(result)` needs the runtime's store of mutations, which the compiler installs in the module that calls it.
 * Whatever type the api has there: one made of the api's own, or one the project writes for what it is handed. A module
 * whose `accept` is a package's, the DOM's or its own does not load the store. The api's calls outside a render
 * (`preload`, `pages`, `watch`, `setDirectives`) install what runs them the same way, off the api or a type made of
 * its; their names are common, so a property of the project's own or a package's by that name installs nothing.
 */
import { copyFileSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, resolveConfig } from '../src/index.ts';
import { runtimeStub } from './projectRuntime.ts';

const scratch = join(dirname(fileURLToPath(import.meta.url)), '.scratch', `accept-${process.pid}`);
mkdirSync(scratch, { recursive: true });
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const API = "import type { api } from './client';\n";
const INSTALLS: Record<string, string> = {
  direct: "import { api } from './client';\nexport const apply = (result: unknown) => api.accept(result);\n",
  destructured:
    "import { api } from './client';\nconst { accept } = api;\nexport const apply = (result: unknown) => accept(result);\n",
  picked: `${API}export const apply = (to: Pick<typeof api, 'accept'>, result: unknown) => to.accept(result);\n`,
  pickedNames: `${API}export const apply = ({ accept }: Pick<typeof api, 'accept'>, result: unknown) => accept(result);\n`,
  omitted: `${API}export const apply = (to: Omit<typeof api, 'fetch'>, result: unknown) => to.accept(result);\n`,
  partial: `${API}export const apply = (to: Partial<typeof api>, result: unknown) => to.accept?.(result);\n`,
  optional: `${API}export const apply = (to: Pick<typeof api, 'accept'> | undefined, result: unknown) => to?.accept(result);\n`,
  written:
    'export interface Sink { accept(result: unknown): void }\nexport const apply = (to: Sink, result: unknown) => to.accept(result);\n',
  writtenProperty:
    'export const apply = (to: { accept: (result: unknown) => void }, result: unknown) => to.accept(result);\n',
};
const CALLS: Record<string, string> = {
  preload:
    "import { api } from './client';\nimport { todo } from './todo';\nexport const load = () => api.preload(todo);\n",
  watch:
    "import { api } from './client';\nimport { todo } from './todo';\nexport const listen = () => api.watch(todo, (state) => state.data?.title);\n",
  pages: `${API}export const loop = (on: Pick<typeof api, 'pages'> | undefined) => on?.pages;\n`,
};
const NOT_CALLS: Record<string, string> = {
  book: 'interface Book { pages: number }\nexport const count = (book: Book) => book.pages;\n',
  watcher: "import { hot } from 'hot';\nexport const listen = () => hot.watch();\n",
  feedLiteral:
    'const feed = { pages: [] as string[], preload: () => {} };\nexport const count = () => (feed.preload(), feed.pages.length);\n',
};
const LEAVES: Record<string, string> = {
  ownClass:
    'class Parser { accept(token: string) { return token; } }\nexport const apply = (token: string) => new Parser().accept(token);\n',
  dom: 'export const apply = (input: HTMLInputElement) => input.accept;\n',
  package: "import { hot } from 'hot';\nexport const apply = () => hot.accept();\n",
  literal: 'const shop = { accept: (order: string) => order };\nexport const apply = () => shop.accept("o1");\n',
};

describe("a module that calls accept or one of the api's calls", () => {
  it(
    'installs what runs it whenever what it calls it on can be the api',
    async () => {
      const root = join(realpathSync(scratch), 'app');
      const files: Record<string, string> = {
        'schema.graphql':
          'type Query { todo: Todo }\ntype Todo { id: ID! title: String! }\ntype Mutation { save: Todo }\n',
        'tsconfig.json': JSON.stringify({
          compilerOptions: {
            target: 'es2022',
            module: 'esnext',
            moduleResolution: 'bundler',
            strict: true,
            skipLibCheck: true,
            lib: ['es2022', 'dom'],
            noEmit: true,
          },
          include: ['src'],
        }),
        'node_modules/hot/package.json': JSON.stringify({ name: 'hot', types: 'index.d.ts' }),
        'node_modules/hot/index.d.ts': 'export declare const hot: { accept(): void; watch(): void };\n',
        'src/todo.ts':
          "import { defineQuery } from './graphql';\nexport const todo = defineQuery((query) => query.todo);\n",
        'src/client.ts':
          "import { connect } from './graphql';\nexport const api = connect({ url: 'http://127.0.0.1:9/graphql' });\n",
        ...Object.fromEntries(
          Object.entries({ ...INSTALLS, ...LEAVES, ...CALLS, ...NOT_CALLS }).map(([name, text]) => [
            `src/${name}.ts`,
            text,
          ]),
        ),
      };
      for (const [name, text] of Object.entries(files)) {
        mkdirSync(dirname(join(root, name)), { recursive: true });
        writeFileSync(join(root, name), text);
      }
      copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
      const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql' }));
      try {
        const installing = (names: string[], install = /installMutations/) =>
          names.filter((name) => install.test(compiler.transform(join(root, 'src', `${name}.ts`))?.code ?? ''));
        expect(installing(Object.keys(INSTALLS))).toEqual(Object.keys(INSTALLS));
        expect(installing(Object.keys(LEAVES))).toEqual([]);
        expect(installing(Object.keys(CALLS), /installApiCalls/)).toEqual(Object.keys(CALLS));
        expect(installing(Object.keys(NOT_CALLS), /installApiCalls/)).toEqual([]);
        // A call is no `accept`: the store of mutations stays out.
        expect(installing(Object.keys(CALLS))).toEqual([]);
      } finally {
        compiler.close();
      }
    },
    compileLimit(2),
  );
});
