/**
 * `withNogql(nextConfig)`: the nogql compiler in a Next.js build, for webpack and Turbopack.
 *
 * Next.js compiles the server graph (server components, route handlers, server actions)
 * and the client graph separately. A definition fetched in a server component holds what
 * client components read of its data, so both graphs must get the same documents:
 *
 * - webpack: `@nogql/unplugin`'s webpack plugin in every compiler Next makes, sharing one
 *   `BuildSession` (Next runs them in one process when the config has a `webpack` function).
 * - Turbopack: `@nogql/next/loader` in `turbopack.rules`, for the project's modules. Turbopack
 *   runs loaders in worker processes, each with a compiler that sees the whole project.
 */
import { fileURLToPath } from 'node:url';
import { BuildSession, type BuildOptions } from '@nogql/compiler';
import nogqlWebpack from '@nogql/unplugin/webpack';
import type { LoaderOptions } from './loader.ts';
import { projectFiles } from './project.ts';

export interface NogqlNextOptions extends BuildOptions {
  /** Where the config is looked up, and what paths resolve against: the directory `next` runs in by default. */
  root?: string;
}

/** The parts of a Next.js config this touches; the rest is passed through as it is. */
export interface NextConfigLike {
  webpack?: ((config: WebpackConfigLike, context: WebpackContextLike) => WebpackConfigLike) | null;
  turbopack?: { rules?: Record<string, unknown>; [key: string]: unknown };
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
      compiler.hooks.thisCompilation.tap('nogql', (compilation) => {
        const current = session();
        if (current.compiler) {
          const changes = projectFiles(current).changes();
          if (changes.length) current.changed(changes);
        }
        compilation.hooks.finishModules.tap('nogql', () => {
          if (!current.compiler) return;
          for (const directory of projectFiles(current).roots) compilation.contextDependencies.add(directory);
        });
      });
    },
  };
}

interface WebpackConfigLike {
  plugins?: unknown[];
  [key: string]: unknown;
}

interface WebpackContextLike {
  dev: boolean;
  isServer: boolean;
  [key: string]: unknown;
}

/** The modules nogql compiles: the project's TypeScript and JavaScript, not `node_modules`. */
const SOURCES = '*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}';

export function withNogql<C extends NextConfigLike>(nextConfig: C = {} as C, options: NogqlNextOptions = {}): C {
  const root = options.root ?? process.cwd();
  // One session for every webpack compiler of this process: the same documents on both sides.
  let session: BuildSession | undefined;
  const shared = (dev: boolean) => {
    if (!session) {
      // The session compiles, so it decides about the development checks: on in `next dev`
      // (webpack's compilers start it as a build, which would leave them out).
      session = new BuildSession({ ...options, verify: options.verify ?? dev });
      const opened = session;
      process.once('exit', () => opened.close());
    }
    return session;
  };
  const loader: LoaderOptions = { root };
  if (options.config !== undefined) loader.config = options.config;
  if (options.verify !== undefined) loader.verify = options.verify;
  return {
    ...nextConfig,
    turbopack: {
      ...nextConfig.turbopack,
      rules: {
        ...nextConfig.turbopack?.rules,
        [SOURCES]: {
          condition: { not: 'foreign' },
          loaders: [{ loader: fileURLToPath(new URL('./loader.js', import.meta.url)), options: loader }],
        },
      },
    },
    webpack(config: WebpackConfigLike, context: WebpackContextLike) {
      config.plugins ??= [];
      const current = shared(context.dev);
      config.plugins.push(nogqlWebpack({ ...options, root, session: current, production: !context.dev, verify: options.verify ?? context.dev }), watchProject(() => current));
      return typeof nextConfig.webpack === 'function' ? nextConfig.webpack(config, context) : config;
    },
  };
}

export default withNogql;
