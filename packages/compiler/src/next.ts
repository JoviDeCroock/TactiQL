/**
 * The files Next.js runs on the server by their place in the project: the app router's route
 * files, the proxy (middleware) and instrumentation. With `serverComponents`, these are where
 * the server starts running a project's code, whoever else imports them: a test, a story or a
 * second route importing a page does not make the page anything else, and neither do the type
 * files Next.js writes into its build directory, which import every page.
 *
 * `withTactiql()` hands the compiler what of the Next.js config decides them (`distDir`,
 * `pageExtensions`); `tactiql check` reads `next.config.*` for the same values. Both go through
 * `nextRoutes`, so the bundler and the CLI agree.
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

/** What of a Next.js config decides where its routes are. */
export interface NextOptions {
  /** The build directory, `.next` by default. Next.js writes a type file per route there. */
  distDir?: string | undefined;
  /** The extensions of route files, `['tsx', 'ts', 'jsx', 'js']` by default. */
  pageExtensions?: readonly string[] | undefined;
  /** The `stale` (seconds) of each `cacheLife` profile the config sets one for (TACTIQL1271). */
  cacheLife?: Readonly<Record<string, number>> | undefined;
  /** `experimental.staleTimes.static` (seconds): the `stale` of the `default` profile when the config gives it none. */
  staticStale?: number | undefined;
}

/** A Next.js project's route conventions, resolved against its root. */
export interface NextRoutes {
  /** The app router's directory: `app`, else `src/app` (Next.js's own rule); none without one. */
  appDir: string | undefined;
  /** Where the proxy (middleware) and instrumentation are: the directory the app directory is in. */
  srcDir: string;
  pageExtensions: readonly string[];
  /** The build directory: nothing in it is a module of the app. */
  distDir: string;
  /** The `stale` (seconds) of each `cacheLife` profile: Next.js's own, and the config's (TACTIQL1271). */
  staleOf: Readonly<Record<string, number>>;
}

/**
 * Next.js leaves a cache entry whose `stale` is under this many seconds out of every prerender,
 * a runtime prefetch's included (`MIN_PREFETCHABLE_STALE` of next/dist/server/use-cache).
 */
export const MIN_PREFETCHABLE_STALE = 30;

/** Next.js's `cacheLife` profiles' `stale`, with `default` from `experimental.staleTimes.static` (300 s unless the config says). */
function staleOfProfiles(options: NextOptions): Record<string, number> {
  const staticStale = options.staticStale ?? 300;
  return { default: staticStale, seconds: 30, minutes: 300, hours: 300, days: 300, weeks: 300, max: 300, ...options.cacheLife };
}

/** What runs a route file, for the messages. */
export type RouteKind =
  | 'page' | 'layout' | 'template' | 'default' | 'loading' | 'error' | 'not-found' | 'forbidden' | 'unauthorized'
  | 'route handler' | 'metadata' | 'proxy' | 'instrumentation';

const CONFIG_FILES = ['next.config.ts', 'next.config.mts', 'next.config.mjs', 'next.config.js', 'next.config.cjs', 'next.config.cts'];
const DEFAULT_EXTENSIONS = ['tsx', 'ts', 'jsx', 'js'];

/** The app router's file conventions that are React components, by name. */
const COMPONENT_FILES: Readonly<Record<string, RouteKind>> = {
  page: 'page',
  layout: 'layout',
  template: 'template',
  default: 'default',
  loading: 'loading',
  error: 'error',
  'global-error': 'error',
  'not-found': 'not-found',
  'global-not-found': 'not-found',
  forbidden: 'forbidden',
  unauthorized: 'unauthorized',
};

/** Metadata files written as code: `icon.tsx`, `opengraph-image2.tsx`, `sitemap.ts`, ... */
const METADATA_FILE = /^(?:(?:icon|apple-icon|opengraph-image|twitter-image)\d?|sitemap|robots|manifest)$/;

/** Whether the project at `root` is a Next.js project: a `next.config.*`, or `next` among its dependencies. */
export function isNextProject(root: string): boolean {
  if (CONFIG_FILES.some((name) => existsSync(join(root, name)))) return true;
  try {
    const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
    return ['dependencies', 'devDependencies', 'peerDependencies'].some((field) => !!manifest[field]?.['next']);
  } catch {
    return false;
  }
}

/** The route conventions of a Next.js project, from the options its config sets. */
export function nextRoutes(root: string, options: NextOptions = {}): NextRoutes {
  // Next.js looks for `app` in the root and then in `src` (`findPagesDir`); proxy and instrumentation sit beside it.
  const appDir = [join(root, 'app'), join(root, 'src', 'app')].find((candidate) => existsSync(candidate));
  const pagesDir = [join(root, 'pages'), join(root, 'src', 'pages')].find((candidate) => existsSync(candidate));
  const srcDir = resolve(appDir ?? pagesDir ?? root, appDir || pagesDir ? '..' : '.');
  return {
    appDir,
    srcDir,
    pageExtensions: options.pageExtensions?.length ? [...options.pageExtensions] : DEFAULT_EXTENSIONS,
    distDir: resolve(root, options.distDir ?? '.next'),
    staleOf: staleOfProfiles(options),
  };
}

/**
 * The options of the project's `next.config.*`, as Next.js loads it: the default export, or
 * what it resolves to when it is a function of the phase. Undefined without one; an error
 * when it cannot be loaded.
 */
export async function loadNextOptions(root: string): Promise<NextOptions | undefined> {
  const file = CONFIG_FILES.map((name) => join(root, name)).find((candidate) => existsSync(candidate));
  if (!file) return undefined;
  const module = await import(pathToFileURL(file).href) as { default?: unknown };
  let config: unknown = module.default ?? module;
  // `module.exports = (phase, { defaultConfig }) => config`: the phase of a production build, which `tactiql check` stands for.
  if (typeof config === 'function') config = await (config as (phase: string, context: { defaultConfig: object }) => unknown)('phase-production-build', { defaultConfig: {} });
  return nextOptionsOf((config ?? {}) as Record<string, unknown>);
}

/** What of a Next.js config decides where its routes are: `withTactiql()` and `loadNextOptions` both take them with this. */
export function nextOptionsOf(config: Readonly<Record<string, unknown>>): NextOptions {
  const { distDir, pageExtensions } = config;
  // The profiles of cacheLife that set a stale, and staleTimes.static: what a private cache's entry is prefetched by (TACTIQL1271).
  const cacheLife: Record<string, number> = {};
  if (config['cacheLife'] && typeof config['cacheLife'] === 'object') {
    for (const [name, profile] of Object.entries(config['cacheLife'] as Record<string, unknown>)) {
      const stale = profile && typeof profile === 'object' ? (profile as Record<string, unknown>)['stale'] : undefined;
      if (typeof stale === 'number') cacheLife[name] = stale;
    }
  }
  const experimental = config['experimental'];
  const staleTimes = experimental && typeof experimental === 'object' ? (experimental as Record<string, unknown>)['staleTimes'] : undefined;
  const staticStale = staleTimes && typeof staleTimes === 'object' ? (staleTimes as Record<string, unknown>)['static'] : undefined;
  // Only the keys that are set: Turbopack takes loader options as JSON, and refuses an undefined.
  return {
    ...(typeof distDir === 'string' ? { distDir } : {}),
    ...(Array.isArray(pageExtensions) ? { pageExtensions: pageExtensions.filter((extension): extension is string => typeof extension === 'string') } : {}),
    ...(Object.keys(cacheLife).length ? { cacheLife } : {}),
    ...(typeof staticStale === 'number' ? { staticStale } : {}),
  };
}

/** Whether a file is in the build directory (or is it). */
export function inBuildDirectory(routes: NextRoutes, file: string): boolean {
  const path = relative(routes.distDir, file);
  return path === '' || (!path.startsWith('..') && !path.startsWith(sep) && !/^[a-zA-Z]:/.test(path));
}

/** What runs a file on the server by its place, if Next.js does. */
export function routeKindOf(routes: NextRoutes, file: string): RouteKind | undefined {
  const name = baseName(routes, file);
  if (name === undefined) return undefined;
  if (dirname(file) === routes.srcDir) {
    if (name === 'proxy' || name === 'middleware') return 'proxy';
    if (name === 'instrumentation') return 'instrumentation';
  }
  if (!routes.appDir) return undefined;
  const path = relative(routes.appDir, file);
  if (path.startsWith('..') || path.startsWith(sep)) return undefined;
  // A private folder (`_components`) is no route segment: its files are no routes.
  if (path.split(/[\\/]/).slice(0, -1).some((segment) => segment.startsWith('_'))) return undefined;
  if (name === 'route') return 'route handler';
  if (Object.hasOwn(COMPONENT_FILES, name)) return COMPONENT_FILES[name];
  if (METADATA_FILE.test(name)) return 'metadata';
  return undefined;
}

/** A file's name without one of the page extensions (`page` of `page.tsx`, or of `page.page.tsx` with `pageExtensions: ['page.tsx']`). */
function baseName(routes: NextRoutes, file: string): string | undefined {
  const name = basename(file);
  for (const extension of routes.pageExtensions) {
    if (name.endsWith(`.${extension}`)) return name.slice(0, -extension.length - 1);
  }
  return undefined;
}
