/**
 * A code splitter in the bundler: a plugin that asks for a project file again under a query and takes one part out of its
 * text, as TanStack Start does with a route's component (`index.tsx?tsr-split=component`). The part is compiled as the
 * file it is of, wherever tactiql() is in the plugins; a file asked for as text is left alone.
 */
import { cpSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, createLogger, createServer, type Logger, type Plugin } from 'vite';
import { afterAll, describe, expect, it } from 'vitest';
import tactiql from '../src/index.ts';
import { linkRuntime } from '../../compiler/test/projectRuntime.ts';
import { compileLimit, lookUntil } from '../../../vitest.shared.ts';
import { viteWatch } from './watching.ts';

const here = dirname(fileURLToPath(import.meta.url));
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-split-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const ROUTE = `import { startQuery } from './graphql';
export const route = { load: () => import('./route?part=component') };
export function Component() {
  return startQuery().viewer?.name;
}
`;

function project(name: string, files: Record<string, string> = {}): string {
  const root = join(scratch, name);
  cpSync(join(here, '..', '..', 'unplugin', 'test', 'fixture'), root, { recursive: true });
  linkRuntime(root);
  rmSync(join(root, 'src', 'broken.ts'));
  for (const [file, text] of Object.entries({
    'route.ts': ROUTE,
    'app.ts': `export { route } from './route';\n`,
    ...files,
  }))
    writeFileSync(join(root, 'src', file), text);
  return root;
}

/** Keeps the component alone in `?part=component`, and all but it in the file itself. */
const splitter = (order?: 'pre'): Plugin => ({
  name: 'splitter',
  enforce: order,
  transform: {
    order,
    handler(code, id) {
      if (!/route\.ts(?:\?|$)/.test(id)) return;
      return {
        code: id.includes('?part=')
          ? code.replace(/^export const route .*$/m, '')
          : code.slice(0, code.indexOf('export function Component')),
        map: null,
      };
    },
  },
});

/** The documents of the component, before and after the edit. */
const NAME = /viewer \{[^}]*\bname\b/;
const TEXT = /todos\([^}]*\btext\b/;
const config = { schema: 'schema.graphql' };
const orders = { first: () => [tactiql({ config }), splitter()], last: () => [splitter(), tactiql({ config })] };

async function bundle(root: string, plugins: Plugin[], logger?: Logger): Promise<string> {
  await build({
    root,
    configFile: false,
    ...(logger ? { customLogger: logger } : { logLevel: 'silent' as const }),
    plugins,
    build: {
      outDir: 'dist',
      lib: { entry: 'src/app.ts', formats: ['es'], fileName: 'app' },
      rollupOptions: { external: [/^@tactiql\/runtime/] },
    },
  });
  return readdirSync(join(root, 'dist'))
    .filter((file) => file.endsWith('js'))
    .map((file) => readFileSync(join(root, 'dist', file), 'utf8'))
    .join('\n');
}

describe('a part of a file, taken out by another plugin', () => {
  it.each(['first', 'last'] as const)(
    'is compiled in a build with tactiql() %s in the plugins',
    async (order) => {
      expect(await bundle(project(`build-${order}`), orders[order]())).toMatch(NAME);
    },
    compileLimit(3),
  );

  it.each(['first', 'last'] as const)(
    'is compiled again on an edit in dev, with tactiql() %s',
    async (order) => {
      const root = project(`dev-${order}`);
      const server = await createServer({
        root,
        configFile: false,
        logLevel: 'silent',
        appType: 'custom',
        plugins: orders[order](),
        server: { middlewareMode: true, ws: false, watch: viteWatch },
        optimizeDeps: { noDiscovery: true, include: [] },
      });
      try {
        const part = async () => (await server.environments.client.transformRequest('/src/route?part=component'))!.code;
        expect(await part()).toMatch(NAME);
        await server.environments.client.transformRequest('/src/route.ts');
        writeFileSync(
          join(root, 'src', 'route.ts'),
          ROUTE.replace('return startQuery().viewer?.name', 'return startQuery().todos({ limit: 1 })[0]?.text'),
        );
        expect(await lookUntil(part, (code) => TEXT.test(code), { timeout: 60_000, every: 100 })).toMatch(TEXT);
      } finally {
        await server.close();
      }
    },
    compileLimit(3),
  );

  it(
    'says so when it was cut before the compiler saw it',
    async () => {
      const said: string[] = [];
      const logger = createLogger('info');
      for (const level of ['info', 'warn', 'warnOnce', 'error'] as const)
        logger[level] = (text) => void said.push(text);
      await bundle(project('cut-before'), [splitter('pre'), tactiql({ config })], logger);
      expect(said.join('\n')).toMatch(
        /route\.ts\?part=component: tactiql does not compile this part of the file.*startQuery\(\) throws when it runs/,
      );
    },
    compileLimit(3),
  );
});

it(
  'leaves a file asked for as text as it is written',
  async () => {
    const root = project('raw', {
      'app.ts': `import text from './todo.ts?raw';\nimport url from './route.ts?url&no-inline';\nexport default [text, url];\n`,
    });
    const output = await bundle(root, [tactiql({ config })]);
    expect(output).toContain('describeTodo(todo: Todo)');
    expect(output).not.toContain('fragment ');
  },
  compileLimit(3),
);
