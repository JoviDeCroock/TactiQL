/**
 * `tactiql init` in an existing app that uses urql: what it finds, what it writes, what it
 * leaves to the app, and that running it again or with --dry-run writes nothing.
 */
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SchemaModel } from '@tactiql/compiler';
import { firstComponent, importsGraphcache, singular } from '../src/init.ts';
import { runCli } from './in-process.ts';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'tactiql.js');
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-init-')));

const SCHEMA = `type Query {
  books: [Book!]!
  book(id: ID!): Book
}

type Mutation {
  addBook(title: String!): Book!
}

type Book {
  id: ID!
  title: String!
  year: Int
}
`;

/** A Vite + React app on urql, as create-vite writes it: a solution tsconfig, its own client and Provider. */
function urqlApp(name: string, files: Record<string, string> = {}): string {
  const dir = join(scratch, name);
  const all: Record<string, string> = {
    'package.json': JSON.stringify(
      {
        name,
        private: true,
        type: 'module',
        dependencies: {
          '@urql/core': '^6.0.4',
          urql: '^5.0.5',
          react: '^19.0.0',
          'react-dom': '^19.0.0',
          '@tactiql/runtime': '*',
        },
        devDependencies: {
          '@tactiql/cli': '*',
          '@tactiql/compiler': '*',
          '@tactiql/vite-plugin': '*',
          typescript: '~5.9.3',
          vite: '^8.0.0',
        },
      },
      null,
      2,
    ),
    'schema.graphql': SCHEMA,
    'tsconfig.json':
      '{\n  "files": [],\n  "references": [{ "path": "./tsconfig.app.json" }, { "path": "./tsconfig.node.json" }]\n}\n',
    'tsconfig.app.json': `{
  "compilerOptions": {
    /* Bundler mode */
    "target": "ES2022",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "moduleResolution": "bundler",
    "jsx": "react-jsx",
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true,
  },
  "include": ["src"]
}
`,
    'tsconfig.node.json':
      '{ "compilerOptions": { "module": "ESNext", "moduleResolution": "bundler", "noEmit": true }, "include": ["vite.config.ts"] }\n',
    'vite.config.ts':
      "import react from '@vitejs/plugin-react';\nimport { defineConfig } from 'vite';\n\nexport default defineConfig({\n  plugins: [react()],\n});\n",
    'src/client.ts':
      "import { cacheExchange, Client, fetchExchange } from 'urql';\n\nexport const client = new Client({ url: '/graphql', exchanges: [cacheExchange, fetchExchange] });\n",
    'src/main.tsx':
      "import { createRoot } from 'react-dom/client';\nimport { Provider } from 'urql';\nimport { App } from './App';\nimport { client } from './client';\n\ncreateRoot(document.getElementById('root')!).render(\n  <Provider value={client}>\n    <App />\n  </Provider>,\n);\n",
    'src/App.tsx': 'export function App() {\n  return <main />;\n}\n',
    ...files,
  };
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  // The repository's packages, as the app's node_modules would have them.
  const modules = join(dir, 'node_modules', '@tactiql');
  mkdirSync(modules, { recursive: true });
  for (const pkg of ['runtime', 'compiler']) {
    spawnSync('ln', ['-s', join(here, '..', '..', pkg), join(modules, pkg)]);
  }
  return dir;
}

/** `tactiql init` in this process, as a process of its own would run it. */
async function init(dir: string, ...args: string[]) {
  const result = await runCli(dir, ['init', ...args]);
  return { ...result, json: args.includes('--json') && result.stdout ? JSON.parse(result.stdout) : undefined };
}

/** Every file under `dir` (node_modules aside) with its text, to compare before and after. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (at: string) => {
    for (const entry of readdirSync(at)) {
      if (entry === 'node_modules') continue;
      const path = join(at, entry);
      if (statSync(path).isDirectory()) walk(path);
      else out[relative(dir, path)] = readFileSync(path, 'utf8');
    }
  };
  walk(dir);
  return out;
}

describe('tactiql init in an app that uses urql', () => {
  it('finds the schema, the tsconfig, the Vite config and the Provider; writes what is missing, a first component included', async () => {
    const dir = urqlApp('app');
    const { status, stdout, stderr } = await init(dir);
    expect(stderr).toBe('');
    expect(status).toBe(0);
    expect(stdout).toContain('- Schema: schema.graphql (found in the project).');
    expect(stdout).toContain(
      '- tsconfig: tsconfig.app.json (tsconfig.json only references it; it includes src/graphql.ts).',
    );
    expect(stdout).toContain(
      "- urql: the app renders urql's Provider in src/main.tsx with the client of src/client.ts. TactiQL screens run under it as it is",
    );
    expect(stdout).toContain('no second client is added.');
    expect(stdout).toContain('- Vite: added tactiql() first in the plugins of vite.config.ts, and its import.');
    expect(readFileSync(join(dir, 'tactiql.config.ts'), 'utf8')).toContain("  tsconfig: 'tsconfig.app.json',\n");
    expect(readFileSync(join(dir, 'vite.config.ts'), 'utf8')).toBe(
      "import react from '@vitejs/plugin-react';\nimport { defineConfig } from 'vite';\nimport tactiql from '@tactiql/vite-plugin';\n\n" +
        'export default defineConfig({\n  plugins: [tactiql(), react()],\n});\n',
    );
    // The app's own files are left as they are; no second client.
    expect(readFileSync(join(dir, 'src/client.ts'), 'utf8')).toContain('new Client(');
    expect(readFileSync(join(dir, 'tsconfig.json'), 'utf8')).toContain('"files": []');
    expect(stdout).toContain(
      'Wrote tactiql.config.ts\nWrote src/graphql.ts\nWrote src/graphql.testing.ts\nWrote src/QueryRoot.tsx\nWrote src/Books.tsx\nWrote AGENTS.md\n',
    );

    // The first component, on the schema's first query field: it compiles as it is.
    expect(stdout).toContain('  - Render src/Books.tsx under your urql Provider, inside <QueryRoot>.');
    expect(readFileSync(join(dir, 'src/Books.tsx'), 'utf8')).toBe(
      "import { startQuery } from './graphql';\n\nexport function Books() {\n  const query = startQuery();\n  const books = query.books;\n" +
        '  return (\n    <ul>\n      {books.map((book) => (\n        <li key={book.id}>{book.title}</li>\n      ))}\n    </ul>\n  );\n}\n',
    );
    const check = await runCli(dir, ['check']);
    expect(check.stdout).toContain('1 operation(s) OK');
    expect(check.status).toBe(0);
  });

  it("writes a component with the first field's required arguments as props", async () => {
    const dir = urqlApp('args', {
      'schema.graphql':
        'type Query { book(id: ID!, lang: String = "en"): Book }\ntype Book { id: ID! title: String! }\n',
    });
    const json = (await init(dir, '--json')).json;
    expect(json.component.code).toBe(
      "import { startQuery } from './graphql';\n\nexport function BookView({ id }: { id: string }) {\n  const query = startQuery();\n  const book = query.book({ id });\n" +
        '  if (book == null) return <p>Not found</p>;\n  return <p>{book.title}</p>;\n}\n',
    );
    expect((await runCli(dir, ['check'])).status).toBe(0);
  });

  it('prefers a field the user renders without inventing a value: an object with no required argument, then one with plain props, then any', async () => {
    const book = 'type Book { id: ID! title: String! }\n';
    const named = async (query: string) => {
      const code = (
        await init(urqlApp(`first-${query.length}`, { 'schema.graphql': `type Query { ${query} }\n${book}` }), '--json')
      ).json.component.code as string;
      return code
        .match(/export function (\w+)\((.*)\) \{/)!
        .slice(1)
        .join(' ');
    };
    expect(await named('version: String! book(id: ID!): Book books: [Book!]!')).toBe('Books ');
    expect(await named('version: String! book(id: ID!): Book')).toBe('BookView { id }: { id: string }');
    // An argument with a default is not a prop: `lang` is left to the schema.
    expect(await named('book(id: ID!, lang: String! = "en"): Book')).toBe('BookView { id }: { id: string }');
    expect(await named('count(min: Int!): Int! version: String')).toBe('Count { min }: { min: number }');
  });

  it("skips the server's own fields and scalars (federation's) and a field whose required argument is no plain prop", async () => {
    const schema =
      'scalar _Any\nscalar DateTime\nunion _Entity = Book\ntype _Service { sdl: String }\ninput BookFilter { title: String }\n' +
      'type Query {\n  _entities(representations: [_Any!]!): [_Entity]!\n  _service: _Service!\n  search(filter: BookFilter!): [Book!]!\n  entities: [Entity!]!\n}\n' +
      'type Entity { id: ID! name: String! }\ntype Book { id: ID! title: String! published: DateTime }\n';
    const dir = urqlApp('federation', { 'schema.graphql': schema });
    const { stdout } = await init(dir, '--dry-run');
    expect(stdout).toContain('Custom scalars typed unknown: DateTime. Give them TypeScript types');
    expect(stdout).not.toContain('_Any');
    const json = (await init(dir, '--json')).json;
    expect(json.component.code).toBe(
      "import { startQuery } from './graphql';\n\nexport function Entities() {\n  const query = startQuery();\n  const entities = query.entities;\n" +
        '  return (\n    <ul>\n      {entities.map((entity) => (\n        <li key={entity.id}>{entity.name}</li>\n      ))}\n    </ul>\n  );\n}\n',
    );
    expect((await runCli(dir, ['check'])).status).toBe(0);
  });

  it.each([
    ['books', 'book'],
    ['entities', 'entity'],
    ['addresses', 'address'],
    ['boxes', 'box'],
    ['matches', 'match'],
    ['days', 'day'],
    ['class', 'item'],
    ['data', 'item'],
  ])('the item of a list named %s is %s', (name, item) => expect(singular(name)).toBe(item));

  it.each([
    ["import { cacheExchange } from '@urql/exchange-graphcache';", true],
    ['import {\n  cacheExchange,\n} from "@urql/exchange-graphcache";', true],
    ["import * as graphcache from '@urql/exchange-graphcache';", true],
    ["export * from '@urql/exchange-graphcache/extras';", true],
    ["const { cacheExchange } = await import('@urql/exchange-graphcache');", true],
    ["const { cacheExchange } = require('@urql/exchange-graphcache');", true],
    ["import { a } from 'a'; // the document cache\nimport { cacheExchange } from '@urql/exchange-graphcache';", true],
    ["import { normalizedCache } from '@tactiql/runtime/graphcache';", true],
    ['// Consider @urql/exchange-graphcache if we need offline support.', false],
    ["// import { cacheExchange } from '@urql/exchange-graphcache';", false],
    ["/*\nimport { cacheExchange } from '@urql/exchange-graphcache';\n*/", false],
    ["import type { Cache } from '@urql/exchange-graphcache';", false],
    ["const hint = 'see @urql/exchange-graphcache';", false],
  ])('finds Graphcache in an app by its imports: %s is %s', (text, found) =>
    expect(importsGraphcache(text)).toBe(found),
  );

  it('names and reads in the first component only what TypeScript takes, whatever the schema calls it', () => {
    const code = (query: string, types = '') =>
      firstComponent(SchemaModel.fromSDL(`type Query { ${query} } ${types}`), 'graphql')?.code;
    expect(code('query: String!')).toContain('const queryValue = query.query;');
    expect(code('class: String!')).toContain('const classValue = query.class;');
    expect(code('string: String!')).toContain('export function StringView()');
    expect(code('book(book: ID!, default: Int!): String')).toContain(
      '({ book, bookDefault }: { book: string; bookDefault: number }) {\n  const query = startQuery();\n' +
        '  const bookValue = query.book({ book, default: bookDefault });',
    );
    expect(code('book(key: ID!, bookKey: ID!): String')).toContain(
      'query.book({ key: bookKey, bookKey: bookBookKey })',
    );
    expect(code('indexs: [String!]!')).toContain('indexs.map((indexItem, index) =>');
    // What does not render as text, or tells no rows apart.
    expect(code('books: [Book!]!', 'scalar Time type Book { id: ID title: Time! note: String }')).toContain(
      '<li key={book.id ?? index}>{book.note}</li>',
    );
    expect(code('books: [Book!]!', 'type Book { id: Boolean! note: String }')).toContain('<li key={index}>');
    // A list of lists is no list to show, nor a prop to take.
    expect(code('grid: [[Int!]!]! a(cells: [[Int!]!]!): Int b: Int')).toContain('query.b;');
    expect(code('a(b: constructor!): Int c: Int', 'scalar constructor')).toContain('query.c;');
    // A list without its limit may be all there is. A `limit` of something else is another thing.
    expect(code('books(limit: Int!): [String!]!')).toContain(
      'Books() {\n  const query = startQuery();\n  const books = query.books({ limit: 10 });',
    );
    expect(code('books(first: Int! = 50): [String!]!')).toContain('query.books({ first: 10 })');
    expect(code('me(limit: Int): String')).toContain('query.me()');
    expect(code('books(ids: [ID]!): Int')).toContain('{ ids: readonly (string | null)[] }');
    expect(code('books(first: Int, after: ID): [Book!]!', 'type Book { id: ID! }')).toContain('books({ first: 10 })');
  });

  it('takes --config, and a schema file with a quote in its name', async () => {
    const dir = urqlApp('named-config', {
      "it's.graphql": SCHEMA,
      'config/dev.json': '{ "schema": "../it\'s.graphql", "output": "../generated/api.ts" }',
    });
    expect((await init(dir, '--config', 'config/dev.json')).status).toBe(0);
    expect(Object.keys(snapshot(dir))).toEqual(expect.arrayContaining(['generated/api.ts', 'generated/QueryRoot.tsx']));
    expect(Object.keys(snapshot(dir))).not.toContain('tactiql.config.ts');
    const quoted = urqlApp('quoted', { "it's.graphql": SCHEMA });
    expect((await init(quoted, '--schema', "it's.graphql")).status).toBe(0);
    expect(readFileSync(join(quoted, 'tactiql.config.ts'), 'utf8')).toContain("schema: 'it\\'s.graphql'");
  });

  it("a Next.js app: the next steps show one api per request naming the visitor's session", async () => {
    const dir = urqlApp('next-app');
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    manifest.dependencies.next = '^15.0.0';
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest));
    const { status, stdout } = await init(dir, '--dry-run');
    expect(status).toBe(0);
    expect(stdout).toContain("connect({ url, fetchOptions, session: (await cookies()).get('session-id')?.value })");
    expect(stdout).toContain("connect({ url: '/graphql', session })");
    // A component is a server one there unless it says otherwise: startQuery() is an error in it, and it
    // cannot hand the boundary its fallback function.
    await init(dir);
    expect(readFileSync(join(dir, 'src/QueryRoot.tsx'), 'utf8')).toMatch(/^'use client';\n\nimport /);
    rmSync(join(dir, 'tactiql.config.ts'));
    for (const file of ['src/QueryRoot.tsx', 'src/Books.tsx']) rmSync(join(dir, file));
    expect((await init(dir, '--dry-run', '--json')).json.component.code).toMatch(/^'use client';\n\nimport /);
    expect((await init(urqlApp('not-next'), '--dry-run')).stdout).not.toContain('session-id');
    // No Graphcache: nothing about keys.
    expect((await init(urqlApp('no-graphcache'), '--dry-run')).stdout).not.toContain('Graphcache keeps');
  });

  it('without @tactiql/runtime in the app: the next steps install it, and check says where once a module starts a query', async () => {
    const dir = urqlApp('no-runtime');
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    delete manifest.dependencies['@tactiql/runtime'];
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest));
    rmSync(join(dir, 'node_modules', '@tactiql', 'runtime'));
    const { status, stdout } = await init(dir);
    expect(status).toBe(0);
    // No lockfile above the app: npm's form.
    expect(stdout).toContain(
      'Install the runtime the generated module imports: "npm install @tactiql/runtime" (the version of tactiql).',
    );
    expect((await init(urqlApp('with-runtime'), '--dry-run')).stdout).not.toContain('Install the runtime');
    writeFileSync(
      join(dir, 'src', 'App.tsx'),
      "import { startQuery } from './graphql';\n\nexport function App() {\n  return <main>{startQuery().books.map((book) => <p key={book.id}>{book.title}</p>)}</main>;\n}\n",
    );
    const check = await runCli(dir, ['check']);
    expect(check.status).toBe(1);
    expect(check.stdout + check.stderr).toContain('TACTIQL1353');
    expect(check.stdout + check.stderr).toContain(
      'Note: @tactiql/runtime is not a dependency of package.json, the package of src/graphql.ts, which imports it: run "npm install @tactiql/runtime" there.',
    );
  });

  it('run again, writes nothing', async () => {
    const dir = urqlApp('twice');
    expect((await init(dir)).status).toBe(0);
    const before = snapshot(dir);
    const again = await init(dir);
    expect(again.status).toBe(0);
    expect(again.stdout).toContain('- Config: tactiql.config.ts exists; using it as it is.');
    expect(again.stdout).toContain('- Vite: vite.config.ts already has @tactiql/vite-plugin.');
    expect(again.stdout).toContain('- QueryRoot: src/QueryRoot.tsx exists; left as it is.');
    expect(again.stdout).toContain('Nothing to write.');
    expect(snapshot(dir)).toEqual(before);
  });

  it('writes the first component once, never over a file, and not where a module already starts a query', async () => {
    const dir = urqlApp('example-once');
    await init(dir);
    rmSync(join(dir, 'src/Books.tsx'));
    const again = await init(dir);
    expect(again.stdout).toContain('Write a component, src/Books.tsx, and render it');
    expect(Object.keys(snapshot(dir))).not.toContain('src/Books.tsx');
    // A link of that name leads out of the app, or nowhere: init writes nothing through it.
    const linked = urqlApp('example-link');
    symlinkSync(join('..', '..', 'nowhere.tsx'), join(linked, 'src/Books.tsx'));
    mkdirSync(join(linked, 'src/a'));
    symlinkSync('a', join(linked, 'src/dir.ts'));
    expect((await init(linked)).status).toBe(0);
    expect(existsSync(join(linked, '../nowhere.tsx'))).toBe(false);
    // A file of that name is the app's.
    const own = urqlApp('example-own', { 'src/Books.tsx': '// mine\n' });
    await init(own);
    expect(readFileSync(join(own, 'src/Books.tsx'), 'utf8')).toBe('// mine\n');
    // Another module to copy from: that one is what agents are pointed at, not its test.
    const query =
      "import { startQuery } from './graphql';\nexport const Shelf = () => <p>{startQuery().books.length}</p>;\n";
    const has = urqlApp('example-has', { 'src/Shelf.tsx': query, 'src/A.test.tsx': query });
    await init(has);
    expect(Object.keys(snapshot(has))).not.toContain('src/Books.tsx');
    expect(readFileSync(join(has, 'AGENTS.md'), 'utf8')).toContain('- **Copy** `src/Shelf.tsx` or another');
  });

  // ESLint (9 and 10, default settings) reports the generated module's /* eslint-disable */ as
  // unused: create-vite's config gets the generated files in its globalIgnores.
  it('adds the generated files to the globalIgnores of the ESLint config, or says to', async () => {
    const config =
      "import js from '@eslint/js'\nimport { defineConfig, globalIgnores } from 'eslint/config'\n\nexport default defineConfig([\n  globalIgnores(['dist']),\n  { files: ['**/*.{ts,tsx}'], extends: [js.configs.recommended] },\n])\n";
    const dir = urqlApp('eslint', { 'eslint.config.js': config });
    const first = await init(dir);
    expect(first.status).toBe(0);
    expect(first.stdout).toContain(
      '- ESLint: added src/graphql.ts and src/graphql.testing.ts (generated) to the globalIgnores of eslint.config.js.',
    );
    expect(readFileSync(join(dir, 'eslint.config.js'), 'utf8')).toBe(
      config.replace("globalIgnores(['dist'])", "globalIgnores(['dist', 'src/graphql.ts', 'src/graphql.testing.ts'])"),
    );
    expect((await init(dir)).stdout).toContain(
      '- ESLint: eslint.config.js already ignores src/graphql.ts and src/graphql.testing.ts.',
    );

    const other = urqlApp('eslint-other', { 'eslint.config.mjs': 'export default [{ rules: {} }];\n' });
    expect((await init(other)).stdout).toContain(
      '- ESLint: eslint.config.mjs not edited (it has no globalIgnores([...])). Add src/graphql.ts and src/graphql.testing.ts to its ignores (generated).',
    );
    expect(readFileSync(join(other, 'eslint.config.mjs'), 'utf8')).toBe('export default [{ rules: {} }];\n');
  });

  // TypeScript 7 dropped baseUrl; the compiler follows paths, not baseUrl. TypeScript 5 apps still have it.
  it('takes the generated module for part of a tsconfig where TypeScript does', async () => {
    const said: Record<string, boolean> = {};
    for (const include of [
      '.',
      './',
      './src/',
      '**/src',
      '*rc',
      '**/graphql.ts',
      '**/raphql.ts',
      'src/**/raphql.ts',
      'lib/**/*',
    ]) {
      const dir = urqlApp(`include-${Object.keys(said).length}`, {
        'tsconfig.json': JSON.stringify({ include: [include] }),
      });
      const { stdout } = await init(dir, '--dry-run');
      expect(stdout).toMatch(/tsconfig\.json (includes|does not include) src\/graphql\.ts/);
      said[include] = stdout.includes('tsconfig.json includes src/graphql.ts.');
    }
    // As "tsc --listFilesOnly" lists them.
    expect(said).toEqual({
      '.': true,
      './': true,
      './src/': true,
      '**/src': true,
      '*rc': false,
      '**/graphql.ts': true,
      '**/raphql.ts': false,
      'src/**/raphql.ts': false,
      'lib/**/*': false,
    });
  });

  it('says what to do about a baseUrl in the tsconfig', async () => {
    const app = (name: string, baseUrl: string) => {
      const dir = urqlApp(name);
      const path = join(dir, 'tsconfig.app.json');
      writeFileSync(
        path,
        readFileSync(path, 'utf8').replace(
          '"compilerOptions": {',
          `"compilerOptions": {\n    "baseUrl": "${baseUrl}",`,
        ),
      );
      return dir;
    };
    const src = app('base-url-src', 'src');
    const said = (await init(src, '--dry-run')).stdout;
    expect(said).toContain(
      '- tsconfig: tsconfig.app.json sets "baseUrl", which TypeScript 7 dropped: tactiql does not follow an import through it',
    );
    expect(said).toContain(
      '"paths": { "*": ["./src/*"] } in its place (TypeScript 6\'s replacement), which tactiql follows. With "baseUrl", or that "paths" entry, src/graphql.ts takes the place of the graphql package',
    );
    const root = app('base-url-root', '.');
    const rootSaid = (await init(root, '--dry-run')).stdout;
    expect(rootSaid).toContain(
      '"paths": { "*": ["./*"] } in its place (TypeScript 6\'s replacement), which tactiql follows.\n',
    );
    expect((await init(urqlApp('base-url-none'), '--dry-run')).stdout).not.toContain('baseUrl');
  });

  it('--dry-run prints the decisions and writes nothing', async () => {
    const dir = urqlApp('dry');
    const before = snapshot(dir);
    const dry = await init(dir, '--dry-run');
    expect(dry.status).toBe(0);
    expect(dry.stdout).toMatch(/^Dry run: nothing is written\.\n/);
    expect(dry.stdout).toContain(
      '- Config: would write tactiql.config.ts (schema, output src/graphql.ts, tsconfig tsconfig.app.json).',
    );
    expect(dry.stdout).toContain('Would write src/graphql.ts\n');
    expect(dry.stdout).toContain('Would edit vite.config.ts\n');
    expect(snapshot(dir)).toEqual(before);
    // The same decisions as the run that writes them.
    const run = await init(dir);
    const decisions = (text: string) =>
      text
        .split('\n')
        .filter((line) => line.startsWith('- '))
        .map((line) => line.replace(/would write|would add/g, (verb) => (verb === 'would add' ? 'added' : 'wrote')));
    expect(decisions(run.stdout)).toEqual(decisions(dry.stdout));
  });

  it('leaves a Vite config it cannot edit safely to the app, and prints the two lines', async () => {
    const config =
      "import react from '@vitejs/plugin-react';\nimport { defineConfig } from 'vite';\n\nexport default defineConfig(({ mode }) => ({\n" +
      "  plugins: mode === 'test' ? [react()] : [react(), inspect()],\n}));\n";
    const dir = urqlApp('vite-manual', { 'vite.config.ts': config });
    const { status, stdout } = await init(dir);
    expect(status).toBe(0);
    expect(stdout).toContain(
      "- Vite: vite.config.ts not edited (it has no plugins: [...] array). Add these two lines yourself:\n      import tactiql from '@tactiql/vite-plugin';\n      plugins: [tactiql(), react()]  // tactiql() first",
    );
    expect(readFileSync(join(dir, 'vite.config.ts'), 'utf8')).toBe(config);
    const two =
      "import react from '@vitejs/plugin-react';\nexport default { plugins: [react()], worker: { plugins: [] } };\n";
    const other = urqlApp('vite-two', { 'vite.config.ts': two });
    expect((await init(other)).stdout).toContain('- Vite: vite.config.ts not edited (it has 2 plugins arrays).');
    expect(readFileSync(join(other, 'vite.config.ts'), 'utf8')).toBe(two);
  });

  it('without a schema file, says how to introspect the endpoint', async () => {
    const dir = urqlApp('no-schema');
    spawnSync('rm', [join(dir, 'schema.graphql')]);
    const { status, stderr } = await init(dir);
    expect(status).toBe(2);
    expect(stderr).toContain('tactiql init --schema https://your.api/graphql');
    expect(stderr).toContain('--header "Authorization: Bearer $TOKEN"');
  });
});

describe('tactiql init --schema <url>', () => {
  let server: Server;
  let url: string;
  const TOKEN = 'secret-token-1234';
  beforeAll(async () => {
    // graphql is the compiler's dependency; a server that answers introspection with it.
    const graphql = createRequire(join(here, '..', '..', 'compiler', 'package.json'))('graphql') as {
      buildSchema(source: string): unknown;
      graphql(args: { schema: unknown; source: string }): Promise<unknown>;
    };
    const schema = graphql.buildSchema(SCHEMA);
    server = createServer(async (req, res) => {
      // A throw here answers with its message: a response never ended leaves init waiting for good.
      try {
        let body = '';
        for await (const chunk of req) body += chunk;
        if (req.headers.authorization !== `Bearer ${TOKEN}`) {
          res
            .writeHead(401, { 'content-type': 'application/json' })
            .end(JSON.stringify({ errors: [{ message: 'Unauthorized' }] }));
          return;
        }
        const { query } = JSON.parse(body);
        const result = await graphql.graphql({ schema, source: query });
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result));
      } catch (error) {
        res.writeHead(500, { 'content-type': 'application/json' }).end(
          JSON.stringify({
            errors: [{ message: `the test's server threw: ${String((error as Error)?.message ?? error)}` }],
          }),
        );
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}/graphql`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  /** Async: the endpoint is served by this process. */
  function initAsync(
    dir: string,
    ...args: string[]
  ): Promise<{ status: number | null; stdout: string; stderr: string }> {
    return new Promise((resolve) => {
      const child = spawn(process.execPath, [bin, 'init', ...args], {
        cwd: dir,
        env: { ...process.env, NO_COLOR: '1' },
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (data) => (stdout += data));
      child.stderr.on('data', (data) => (stderr += data));
      child.on('close', (status) => resolve({ status, stdout, stderr }));
    });
  }

  it('introspects the endpoint into schema.graphql, with a header that is written nowhere', async () => {
    const dir = urqlApp('endpoint');
    spawnSync('rm', [join(dir, 'schema.graphql')]);
    const refused = await initAsync(dir, '--schema', url);
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain(
      `tactiql: introspecting ${url} failed: Unauthorized. If the endpoint needs a header, pass it: --header "Authorization: Bearer $TOKEN"`,
    );

    const { status, stdout, stderr } = await initAsync(
      dir,
      '--schema',
      url,
      '--header',
      `Authorization: Bearer ${TOKEN}`,
    );
    expect(stderr).toBe('');
    expect(status).toBe(0);
    expect(stdout).toContain(
      `- Schema: introspected ${url} with 1 header(s) from the command line, written nowhere; wrote its SDL to schema.graphql.`,
    );
    const sdl = readFileSync(join(dir, 'schema.graphql'), 'utf8');
    expect(sdl).toContain('type Book {\n  id: ID!\n  title: String!\n  year: Int\n}');
    expect(readFileSync(join(dir, 'tactiql.config.ts'), 'utf8')).toContain("schema: 'schema.graphql'");
    expect(readFileSync(join(dir, 'src/graphql.ts'), 'utf8')).toContain('export type Book = {');
    for (const [file, text] of Object.entries(snapshot(dir))) expect(text, file).not.toContain(TOKEN);

    // Again: the SDL is the same, nothing is written.
    const again = await initAsync(dir, '--schema', url, '--header', `Authorization: Bearer ${TOKEN}`);
    expect(again.stdout).toContain('schema.graphql is up to date.');
    expect(again.stdout).toContain('Nothing to write');
  });

  it('--dry-run introspects and writes nothing', async () => {
    const dir = urqlApp('endpoint-dry');
    spawnSync('rm', [join(dir, 'schema.graphql')]);
    const before = snapshot(dir);
    const { status, stdout } = await initAsync(
      dir,
      '--schema',
      url,
      '--header',
      `Authorization: Bearer ${TOKEN}`,
      '--dry-run',
    );
    expect(status).toBe(0);
    expect(stdout).toContain('would write its SDL to schema.graphql');
    expect(stdout).toContain('Would write schema.graphql\n');
    expect(stdout).toContain('Would write src/Books.tsx\n');
    expect(snapshot(dir)).toEqual(before);
  });
});
