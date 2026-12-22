/**
 * `api.accept(result)` needs the runtime's store of mutations, which the compiler installs in the module that calls it.
 * Whatever type the api has there: one made of the api's own, or one the project writes for what it is handed. A module
 * whose `accept` is a package's, the DOM's or its own does not load the store.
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
  destructured: "import { api } from './client';\nconst { accept } = api;\nexport const apply = (result: unknown) => accept(result);\n",
  picked: `${API}export const apply = (to: Pick<typeof api, 'accept'>, result: unknown) => to.accept(result);\n`,
  pickedNames: `${API}export const apply = ({ accept }: Pick<typeof api, 'accept'>, result: unknown) => accept(result);\n`,
  omitted: `${API}export const apply = (to: Omit<typeof api, 'fetch'>, result: unknown) => to.accept(result);\n`,
  partial: `${API}export const apply = (to: Partial<typeof api>, result: unknown) => to.accept?.(result);\n`,
  optional: `${API}export const apply = (to: Pick<typeof api, 'accept'> | undefined, result: unknown) => to?.accept(result);\n`,
  written: 'export interface Sink { accept(result: unknown): void }\nexport const apply = (to: Sink, result: unknown) => to.accept(result);\n',
  writtenProperty: 'export const apply = (to: { accept: (result: unknown) => void }, result: unknown) => to.accept(result);\n',
};
const LEAVES: Record<string, string> = {
  ownClass: 'class Parser { accept(token: string) { return token; } }\nexport const apply = (token: string) => new Parser().accept(token);\n',
  dom: 'export const apply = (input: HTMLInputElement) => input.accept;\n',
  package: "import { hot } from 'hot';\nexport const apply = () => hot.accept();\n",
  literal: 'const shop = { accept: (order: string) => order };\nexport const apply = () => shop.accept("o1");\n',
};

describe('a module that calls accept', () => {
  it('installs the store of mutations whenever what it calls it on can be the api', async () => {
    const root = join(realpathSync(scratch), 'app');
    const files: Record<string, string> = {
      'schema.graphql': 'type Query { todo: Todo }\ntype Todo { id: ID! title: String! }\ntype Mutation { save: Todo }\n',
      'tsconfig.json': JSON.stringify({ compilerOptions: { target: 'es2022', module: 'esnext', moduleResolution: 'bundler', strict: true, skipLibCheck: true, lib: ['es2022', 'dom'], noEmit: true }, include: ['src'] }),
      'node_modules/hot/package.json': JSON.stringify({ name: 'hot', types: 'index.d.ts' }),
      'node_modules/hot/index.d.ts': 'export declare const hot: { accept(): void };\n',
      'src/client.ts': "import { connect } from './graphql';\nexport const api = connect({ url: 'http://127.0.0.1:9/graphql' });\n",
      ...Object.fromEntries(Object.entries({ ...INSTALLS, ...LEAVES }).map(([name, text]) => [`src/${name}.ts`, text])),
    };
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), text);
    }
    copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
    const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql' }));
    try {
      const installing = (names: string[]) => names.filter((name) => /installMutations/.test(compiler.transform(join(root, 'src', `${name}.ts`))?.code ?? ''));
      expect(installing(Object.keys(INSTALLS))).toEqual(Object.keys(INSTALLS));
      expect(installing(Object.keys(LEAVES))).toEqual([]);
    } finally {
      compiler.close();
    }
  }, compileLimit(2));
});
