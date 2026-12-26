/**
 * With `serverComponents`, a Next.js project's route files are where the server starts running
 * its code, by their place: `withTactiql()` hands the compiler the `distDir` and `pageExtensions`
 * of the config it wraps, and `tactiql check` reads them from `next.config.*`. Both must find
 * the same routes, and so report the same hooks.
 */
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { BuildSession, Compiler, loadConfig, type Diagnostic } from '@tactiql/compiler';
import { withTactiql } from '../src/index.ts';
import type { LoaderOptions } from '../src/loader.ts';

// Sessions in this process, where the test sees them: the shared compiler process has its own test (shared-compiler.test.ts).
process.env.TACTIQL_NEXT_SHARED_COMPILER = '0';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, '..', '..', 'compiler', 'test', 'fixtures', 'rsc');
/** Beside the fixture, so the copy resolves what the fixture resolves. */
const root = join(here, '..', '..', 'compiler', 'test', '.scratch', `next-routes-${process.pid}`);

const NEXT_CONFIG = `// Route files end in .page.tsx; the build goes to out/.
export default { distDir: 'out', pageExtensions: ['page.tsx', 'page.ts'] };
`;

beforeAll(() => {
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  cpSync(fixture, root, {
    recursive: true,
    filter: (source) => !source.includes(`${fixture}/.next`) && !source.endsWith('next.config.mjs'),
  });
  writeFileSync(join(root, 'next.config.mjs'), NEXT_CONFIG);
  writeFileSync(
    join(root, 'tactiql.config.json'),
    JSON.stringify({ schema: 'schema.graphql', keyFields: false, serverComponents: true }),
  );
  // A route by the configured extension, rendering a component with a hook: TACTIQL1185.
  const route = join(root, 'src', 'app', 'ext', 'page.page.tsx');
  mkdirSync(dirname(route), { recursive: true });
  writeFileSync(
    route,
    `import { LiveTitle } from '../bad/LiveTitle';\nexport default function Page() { return <LiveTitle id="1" />; }\n`,
  );
  // What Next.js writes into the build directory for that route, which imports it.
  const types = join(root, 'out', 'types', 'app', 'ext', 'page.ts');
  mkdirSync(dirname(types), { recursive: true });
  writeFileSync(
    types,
    `import * as entry from '../../../../src/app/ext/page.page.js';\nexport type Check = typeof entry.default;\n`,
  );
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const summary = (diagnostics: readonly Diagnostic[]) =>
  diagnostics
    .map(
      (diagnostic) =>
        `${diagnostic.code} ${diagnostic.file.slice(root.length + 1)}:${diagnostic.line}:${diagnostic.column}`,
    )
    .sort();

describe('the routes of a Next.js project', () => {
  it(
    'are the same for tactiql check (next.config.*) and the bundler (withTactiql())',
    { timeout: compileLimit(1) },
    async () => {
      // tactiql check: the config file, and next.config.* read for what it does not say.
      const config = await loadConfig(root);
      expect(config.next).toMatchObject({
        distDir: join(root, 'out'),
        pageExtensions: ['page.tsx', 'page.ts'],
        appDir: join(root, 'src', 'app'),
      });
      const cli = await Compiler.create(config);
      const checked = summary(cli.check().diagnostics);
      cli.close();

      // The bundler: Next.js loads next.config.*, whose default export is wrapped in withTactiql().
      const nextConfig = (
        (await import(pathToFileURL(join(root, 'next.config.mjs')).href)) as { default: Record<string, unknown> }
      ).default;
      const wrapped = withTactiql(nextConfig, { root });
      const rules = wrapped.turbopack!.rules as Record<string, { loaders: { options: LoaderOptions }[] }>;
      const loader = Object.values(rules)[0]!.loaders[0]!.options;
      expect(loader.next).toEqual({ distDir: 'out', pageExtensions: ['page.tsx', 'page.ts'] });
      const session = new BuildSession({ next: loader.next! });
      await session.start(root, { serve: false, production: true });
      try {
        expect(session.config.next).toEqual(config.next);
        expect(summary(session.compiler!.check().diagnostics)).toEqual(checked);
      } finally {
        session.close();
      }

      // The route by its extension is flagged; page.tsx is no route with these extensions, so what it renders is not.
      expect(checked.filter((line) => line.startsWith('TACTIQL1185'))).toEqual([
        'TACTIQL1185 src/app/bad/LiveTitle.tsx:6:15',
      ]);
    },
  );

  it('are handed to the loader as plain JSON, which Turbopack requires, whatever the config leaves out', () => {
    for (const nextConfig of [
      {},
      { distDir: 'out' },
      { pageExtensions: ['tsx'] },
      { distDir: 'out', pageExtensions: ['tsx'] },
    ]) {
      const rules = withTactiql(nextConfig, { root }).turbopack!.rules as Record<
        string,
        { loaders: { options: LoaderOptions }[] }
      >;
      const options = Object.values(rules)[0]!.loaders[0]!.options;
      expect(JSON.parse(JSON.stringify(options)), JSON.stringify(nextConfig)).toEqual(options);
      expect(Object.values(options.next ?? {}).includes(undefined)).toBe(false);
    }
  });
});
