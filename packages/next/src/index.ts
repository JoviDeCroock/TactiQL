/**
 * `withTactiql(nextConfig)`: the tactiql compiler in a Next.js build, for webpack and Turbopack.
 *
 * Next.js compiles the server graph (server components, route handlers, server actions)
 * and the client graph separately. A definition fetched in a server component holds what
 * client components read of its data, so both graphs must get the same documents:
 *
 * - webpack: `@tactiql/unplugin`'s webpack plugin in every compiler Next makes, sharing one
 *   `BuildSession` (Next runs them in one process when the config has a `webpack` function).
 * - Turbopack: `@tactiql/next/loader` in `turbopack.rules`, for the project's modules. Turbopack
 *   runs loaders in worker processes, which all ask one compiler process of the build (see
 *   `shared-compiler.ts`), a compiler that sees the whole project.
 */
import { createHash } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';
import { BuildSession, findConfigFile, nextOptionsOf, type BuildOptions } from '@tactiql/compiler';
import tactiqlWebpack from '@tactiql/unplugin/webpack';
import { optionsVariable, type LoaderOptions } from './loader.ts';
import { projectFiles } from './project.ts';
import { BUILD_VARIABLE, buildDir, DIR_VARIABLE, noBuildDirWarning, removeOwnMarkers, SHARED_VARIABLE } from './shared-compiler.ts';

/** Whether this process removes, as it ends, the markers of the builds it runs (see `removeOwnMarkers`). */
let removesMarkers = false;

export interface TactiqlNextOptions extends BuildOptions {
  /** Where the config is looked up, and what paths resolve against: the directory `next` runs in by default. */
  root?: string;
}

/** The parts of a Next.js config this touches, by what it reads of them; the rest is passed through as it is. */
export interface NextConfigLike {
  webpack?: ((config: WebpackConfigLike, context: WebpackContextLike) => WebpackConfigLike) | null;
  turbopack?: { rules?: Record<string, unknown>; resolveAlias?: Record<string, unknown>; [key: string]: unknown };
  [key: string]: unknown;
}

/** What a webpack compiler is to the plugin below. */
interface WebpackCompilerLike {
  hooks: {
    thisCompilation: { tap(name: string, fn: (compilation: WebpackCompilationLike) => void): void };
  };
}

interface WebpackCompilationLike {
  contextDependencies: { add(path: string): void };
  hooks: { finishModules: { tap(name: string, fn: () => void): void } };
}

/**
 * Files created in or deleted from the project are changes of other modules' output (a new
 * reader of a definition is part of its document), which webpack's watcher does not report:
 * it watches the files a build read. Each compilation first brings the session up to date
 * with them, and watches the project's directories for the next one.
 */
function watchProject(session: () => BuildSession) {
  return {
    apply(compiler: WebpackCompilerLike) {
      compiler.hooks.thisCompilation.tap('tactiql', (compilation) => {
        const current = session();
        if (current.compiler) {
          const changes = projectFiles(current).changes();
          if (changes.length) current.changed(changes);
        }
        compilation.hooks.finishModules.tap('tactiql', () => {
          if (!current.compiler) return;
          for (const directory of projectFiles(current).roots) compilation.contextDependencies.add(directory);
        });
      });
    },
  };
}

interface WebpackConfigLike {
  plugins?: unknown[];
  cache?: boolean | { version?: string; [key: string]: unknown };
  resolve?: { alias?: Record<string, unknown> | unknown[]; [key: string]: unknown };
  [key: string]: unknown;
}

interface WebpackContextLike {
  dev: boolean;
  isServer: boolean;
  [key: string]: unknown;
}

/**
 * `<Hydrate>`'s way to add HTML while a server renders (see `@tactiql/runtime/insert-html`):
 * Next's `useServerInsertedHTML`, so the results of queries client components fetched
 * during the server's HTML pass reach the browser with the HTML instead of being asked again.
 */
const INSERT_HTML = '@tactiql/runtime/insert-html';

/**
 * Which render `<Hydrate>` is in and when its response ended (see `@tactiql/runtime/request`):
 * Next's request store and `after()`, for the visitor's options of the HTML pass.
 */
const REQUEST = '@tactiql/runtime/request';

/**
 * What a module's output depends on beside its own files and withTactiql's options, for the
 * loader's `stamp`: `@tactiql/next` as it is installed (its version, the code of its loader and
 * of the session host that compiles) and the project's config file, which no module's output
 * names as a dependency.
 */
function inputs(root: string, config: TactiqlNextOptions['config']): string {
  const parts: string[] = [];
  const configFile = typeof config === 'object' ? undefined : findConfigFile(root, config);
  for (const path of [fileURLToPath(new URL('../package.json', import.meta.url)), fileURLToPath(new URL('./loader.js', import.meta.url)), fileURLToPath(new URL('./session-host.js', import.meta.url)), configFile]) {
    if (!path) continue;
    try {
      parts.push(readFileSync(path, 'utf8'));
    } catch {
      // A file that is not there adds nothing to the text.
    }
  }
  return parts.join('\0');
}

/** The modules tactiql compiles: the project's TypeScript and JavaScript, not `node_modules`. */
const SOURCES = '*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}';

/**
 * Where the builds of a Next.js config write the manifest of the build that is running,
 * relative to the root: in its build directory, so that `next dev` never writes the file a
 * production build wrote. `process.env.TACTIQL_MANIFEST` names it in the app's code.
 */
export function buildManifestOf(nextConfig: Pick<NextConfig, 'distDir'>): string {
  const distDir = typeof nextConfig.distDir === 'string' && nextConfig.distDir ? nextConfig.distDir : '.next';
  return join(distDir, 'tactiql', 'persisted-operations.json');
}

/** The compiler in a Next.js build: takes the config of `next.config.ts`, and gives it back with the compiler added. */
export function withTactiql<C extends NextConfig>(given: C = {} as C, options: TactiqlNextOptions = {}): C {
  const nextConfig = given as object as NextConfigLike;
  const root = options.root ?? process.cwd();
  const buildManifest = options.buildManifest ?? buildManifestOf(given);
  // With serverComponents, the route files are where the server starts running the project's
  // code; `tactiql check` reads the same options of next.config.* with the same function.
  const next = nextOptionsOf(nextConfig);
  // One session for every webpack compiler of this process: the same documents on both sides.
  let session: BuildSession | undefined;
  const shared = (dev: boolean) => {
    if (!session) {
      // The session compiles, so it decides about the development checks: on in `next dev`
      // (webpack's compilers start it as a build, which would leave them out).
      session = new BuildSession({ ...options, buildManifest, next, verify: options.verify ?? dev });
      const opened = session;
      process.once('exit', () => opened.close());
    }
    return session;
  };
  const loader: LoaderOptions = { root, buildManifest, next };
  if (options.config !== undefined) loader.config = options.config;
  if (options.verify !== undefined) loader.verify = options.verify;
  if (options.snapshot !== undefined) loader.snapshot = options.snapshot;
  loader.stamp = createHash('sha256').update(JSON.stringify(loader)).update('\0').update(inputs(root, options.config)).digest('hex').slice(0, 16);
  // The loader runs with these whatever options a task of Turbopack's persistent cache carries
  // (see `optionsVariable`): Turbopack's workers start from this process's environment.
  process.env[optionsVariable(root, next.distDir)] = JSON.stringify(loader);
  // This process, for the workers of a build it runs: one that asks once it has ended (a killed
  // build) compiles nothing, whichever process took the worker in (see `buildEnded`).
  process.env[BUILD_VARIABLE] = String(process.pid);
  // The private directory of the shared compiler's sockets (see `shared-compiler.ts`): made here,
  // where the config is evaluated first, and nothing started; Turbopack's workers and the
  // processes Next.js starts inherit it. Removed when this process ends. Where it cannot be
  // made, said here once, and the workers compile on their own without a word each (as with
  // TACTIQL_NEXT_SHARED_COMPILER=0, which the processes this one starts inherit).
  // The process that runs Turbopack evaluates the config too: as it ends, the markers its workers
  // left of the build's one warning go (where no compiler process started, nothing else removes them).
  if (process.env[SHARED_VARIABLE] !== '0' && !removesMarkers) {
    removesMarkers = true;
    process.once('exit', removeOwnMarkers);
  }
  if (process.env[SHARED_VARIABLE] !== '0' && !process.env[DIR_VARIABLE]) {
    const made = buildDir();
    if ('dir' in made) {
      process.env[DIR_VARIABLE] = made.dir;
      process.once('exit', () => rmSync(made.dir, { recursive: true, force: true }));
    } else {
      console.warn(noBuildDirWarning(made.refused));
      process.env[SHARED_VARIABLE] = '0';
    }
  }
  return {
    ...nextConfig,
    // Inlined into the app's code: a route handler reads the manifest of its own build.
    env: { ...(nextConfig.env as Record<string, string> | undefined), TACTIQL_MANIFEST: buildManifest },
    turbopack: {
      ...nextConfig.turbopack,
      resolveAlias: { ...nextConfig.turbopack?.resolveAlias, [INSERT_HTML]: '@tactiql/next/insert-html', [REQUEST]: '@tactiql/next/request' },
      rules: {
        ...nextConfig.turbopack?.rules,
        [SOURCES]: {
          condition: { not: 'foreign' },
          loaders: [{ loader: fileURLToPath(new URL('./loader.js', import.meta.url)), options: loader }],
        },
      },
    },
    webpack(config: WebpackConfigLike, context: WebpackContextLike) {
      // Webpack's persistent cache keeps a module's output until its files change or Next.js's
      // own keys of the config do: withTactiql's options (an environment variable of next.config)
      // and the project's config file are neither.
      if (config.cache && typeof config.cache === 'object') config.cache.version = `${config.cache.version ?? ''}|tactiql:${loader.stamp}`;
      config.plugins ??= [];
      config.resolve ??= {};
      const aliases: [string, string][] = [
        [INSERT_HTML, fileURLToPath(new URL('./insert-html.js', import.meta.url))],
        [REQUEST, fileURLToPath(new URL('./request.js', import.meta.url))],
      ];
      for (const [name, alias] of aliases) {
        if (Array.isArray(config.resolve.alias)) config.resolve.alias.push({ name, alias, onlyModule: true });
        else config.resolve.alias = { ...config.resolve.alias, [`${name}$`]: alias };
      }
      const current = shared(context.dev);
      config.plugins.push(tactiqlWebpack({ ...options, buildManifest, root, session: current, production: !context.dev, verify: options.verify ?? context.dev }), watchProject(() => current));
      return typeof nextConfig.webpack === 'function' ? nextConfig.webpack(config, context) : config;
    },
  } satisfies NextConfigLike as object as C;
}

export default withTactiql;
