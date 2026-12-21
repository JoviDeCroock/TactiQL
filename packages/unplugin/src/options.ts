// Published adapter types use this module directly. Importing the whole unplugin instance
// asks TypeScript for the declarations of every bundler, including ones an app never uses.
import type { BuildOptions, BuildSession } from '@tactiql/compiler';

export type { BuildOptions };

export interface TactiqlUnpluginOptions extends BuildOptions {
  /** Directory the config is looked up in. Defaults to the bundler's (`absWorkingDir`, webpack's `context`), else the current one. */
  root?: string;
  /**
   * Whether this is a production build, for `persisted.stripDocuments: 'production'`.
   * Defaults to webpack's and Rspack's `mode`, esbuild's `define` of `process.env.NODE_ENV`,
   * else `NODE_ENV`.
   */
  production?: boolean;
  /**
   * A session shared by several compilers (Next.js builds its server and client graphs with
   * one webpack compiler each): started once, by the first build that needs it, and never
   * closed here. Whoever made it closes it.
   */
  session?: BuildSession;
}
