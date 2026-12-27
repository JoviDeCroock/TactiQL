/**
 * What a bundler plugin gives a build session, and how a diagnostic reads as a bundler's error.
 * `@tactiql/vite-plugin` and `@tactiql/unplugin` (esbuild, Rollup, Rolldown, webpack, Rspack) are
 * thin adapters around a `BuildSession` (`build.ts`).
 */
import type { TactiqlConfig, ResolvedConfig } from '../project/config.ts';
import type { NextOptions } from '../project/next.ts';
import { formatDiagnostic, type Diagnostic } from '../diagnostics/diagnostics.ts';

export interface BuildOptions {
  /** Inline config, or the path of a config file. Defaults to `tactiql.config.*` in the root. */
  config?: TactiqlConfig | string;
  /**
   * Compile reads of hoisted arguments with the development check (the transform's
   * `verify`). Defaults to on in the Vite dev server and off in builds; documents and
   * ids are the same either way.
   */
  verify?: boolean;
  /**
   * Where every build of this tool, development builds included, writes the manifest of the
   * build that is running, for a server of that build to read (`@tactiql/next`:
   * `<distDir>/tactiql/persisted-operations.json`). With it, `persisted.manifest` is
   * written by production builds only: a dev server never overwrites what a production
   * build wrote.
   */
  buildManifest?: string;
  /**
   * What of the Next.js config decides where its routes are, from `withTactiql()`: with
   * `serverComponents`, route files are where the server starts running the project's code.
   * Without it, `next.config.*` is read for them.
   */
  next?: NextOptions;
  /**
   * Whether a dev server or a watch build keeps the operations snapshot current (on by
   * default, when the project keeps one). A one-off build writes none either way; `false`
   * leaves the file alone in development too: a test harness whose fixture modules must not
   * reach the committed snapshot.
   */
  snapshot?: boolean;
}

export interface BuildMode {
  /** A dev server (Vite's `serve`) rather than a build. */
  serve: boolean;
  /** A production build: Vite's or webpack's `mode`, else `NODE_ENV`. */
  production: boolean;
  /** Vite's hot updates: modules dispose their live queries when replaced (`TransformOptions.hot`). */
  hot?: boolean;
  /**
   * A build that ends with its output, of a tool that keeps no module's output for its next build: what a module
   * depends on is asked for by nobody, so one a whole check left out need not be analysed (`TransformOptions.once`).
   */
  once?: boolean;
}

/**
 * Whether compiled modules leave out their document text: `stripDocuments: true` in
 * every build, `'production'` in production builds only, never in a dev server (urql
 * checks documents there, and devtools show them).
 */
export function stripsDocuments(config: ResolvedConfig, mode: BuildMode): boolean {
  const strip = config.persisted?.stripDocuments ?? false;
  if (mode.serve || !strip) return false;
  return strip === true || mode.production;
}

/** A diagnostic as bundlers take an error: the message, where it is, and the code frame. */
export interface BuildMessage {
  /** `TACTIQL1001: Cannot tell where ...` */
  message: string;
  id: string;
  loc: { file: string; line: number; column: number };
  /** The code frame, related locations and help, as `tactiql check` prints them. */
  frame: string;
  /** Everything at once, for bundlers that print only a message (esbuild, webpack). */
  text: string;
}

/** A diagnostic as a build error or warning; `source` is the text of its file as the tool holds it, for the frame. */
export function messageOf(diagnostic: Diagnostic, root: string, source: string | undefined): BuildMessage {
  const text = formatDiagnostic(diagnostic, { cwd: root, source });
  return {
    message: `${diagnostic.code}: ${diagnostic.message}`,
    id: diagnostic.file,
    loc: { file: diagnostic.file, line: diagnostic.line, column: diagnostic.column - 1 },
    frame: text.split('\n').slice(1).join('\n'),
    text,
  };
}
